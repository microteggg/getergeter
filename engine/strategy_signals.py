"""Read-only strategy layer for the unified dashboard.

The module consumes the existing SMC model and closed OHLC candles.  It never
changes ``smc.py`` or the vendored ``smc_prompt`` package.  BOS is the locked
paper-trading family; BBMA is an explicitly experimental indicator family.
"""
from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass

from resample import TF_SEC

_EPS = 1e-12


@dataclass(frozen=True)
class BosRule:
    key: str
    symbol: str
    tf: str
    scope: str
    align_h4: bool
    require_displacement: bool
    stop_mode: str
    rr: float = 3.0
    status: str = "paper"


# Locked rules derived from the validated candidates.  XAU H1 remains
# provisional because its OOS window is only partial; the dashboard labels it.
BOS_RULES = (
    BosRule("EURUSD_BOS_H1", "EURUSD", "H1", "internal", True, True, "candle", status="priority"),
    BosRule("XAUUSD_BOS_H1", "XAUUSD", "H1", "internal", True, True, "candle", status="provisional"),
    BosRule("XAUUSD_BOS_M15", "XAUUSD", "M15", "swing", True, False, "pivot", status="provisional"),
)
BBMA_TFS = ("M15", "H1", "H4")


def _base_symbol(symbol):
    s = str(symbol or "").upper()
    return s[:-1] if s.endswith("C") and s[:-1] in ("EURUSD", "GBPUSD", "XAUUSD") else s


def _round(value, digits):
    return None if value is None else round(float(value), digits)


def _last_direction(events, close_t, tf, scope="swing"):
    found = None
    sec = TF_SEC[tf]
    for event in events or []:
        if event.get("scope") != scope or event.get("type") not in ("BOS", "CHoCH"):
            continue
        if int(event.get("t", 0)) + sec <= close_t:
            found = event.get("dir")
        else:
            break
    return found


def _pivot_stop(smc, bars, event, direction, atr_value, buffer_atr):
    swing_len = int(smc.get("swing_len") or 1)
    ids = smc.get("s_lows" if direction == "bull" else "s_highs") or []
    candidates = [i for i in ids if i + swing_len <= event["index"]]
    if not candidates:
        return None
    pivot = candidates[-1]
    px = bars[pivot]["l" if direction == "bull" else "h"]
    return px - buffer_atr * atr_value if direction == "bull" else px + buffer_atr * atr_value


def build_bos(symbol, tfs, closed, digits, buffer_atr=0.10):
    base = _base_symbol(symbol)
    rules = [rule for rule in BOS_RULES if rule.symbol == base]
    by_tf = {tf: [] for tf in closed}
    all_signals = []
    h4_smc = ((tfs.get("H4") or {}).get("_smc") or {})
    h4_events = h4_smc.get("events") or []

    for rule in rules:
        bars = closed.get(rule.tf) or []
        analysis = tfs.get(rule.tf) or {}
        smc = analysis.get("_smc") or {}
        atrs = analysis.get("_atr14") or []
        for event in smc.get("events") or []:
            if event.get("type") != "BOS" or event.get("scope") != rule.scope:
                continue
            i = int(event.get("index", -1))
            if not (0 <= i < len(bars)):
                continue
            if rule.require_displacement and not bool(event.get("displacement")):
                continue
            close_t = int(bars[i]["t"]) + TF_SEC[rule.tf]
            h4_dir = _last_direction(h4_events, close_t, "H4", "swing")
            if rule.align_h4 and h4_dir != event.get("dir"):
                continue
            direction = event["dir"]
            entry = float(bars[i]["c"])
            atr_value = float(atrs[i]) if i < len(atrs) and atrs[i] is not None else 0.0
            if rule.stop_mode == "pivot":
                sl = _pivot_stop(smc, bars, event, direction, atr_value, buffer_atr)
            else:
                sl = (float(bars[i]["l"]) - buffer_atr * atr_value if direction == "bull"
                      else float(bars[i]["h"]) + buffer_atr * atr_value)
            if sl is None:
                continue
            risk = entry - sl if direction == "bull" else sl - entry
            if risk <= _EPS:
                continue
            tp1 = entry + risk if direction == "bull" else entry - risk
            tp2 = entry + rule.rr * risk if direction == "bull" else entry - rule.rr * risk
            signal = {
                "id": f"{rule.key}:{event['id']}", "strategy": rule.key, "family": "BOS",
                "status_label": rule.status, "symbol": symbol, "tf": rule.tf,
                "scope": rule.scope, "dir": direction,
                "signal": "BUY" if direction == "bull" else "SELL",
                "t": int(bars[i]["t"]), "close_t": close_t,
                "entry": _round(entry, digits), "sl": _round(sl, digits),
                "tp1": _round(tp1, digits), "tp2": _round(tp2, digits),
                "risk": _round(risk, digits), "rr": rule.rr,
                "model": f"{rule.scope} BOS {rule.tf} direct",
                "h4_aligned": h4_dir == direction, "displacement": bool(event.get("displacement")),
                "source_event": event.get("id"), "execution": "closed_candle_mid",
            }
            by_tf.setdefault(rule.tf, []).append(signal)
            all_signals.append(signal)

    for tf in by_tf:
        by_tf[tf] = sorted(by_tf[tf], key=lambda x: x["close_t"])[-500:]
    all_signals.sort(key=lambda x: x["close_t"])
    latest = all_signals[-1] if all_signals else None
    current = "WAIT"
    if latest:
        bars = closed.get(latest["tf"]) or []
        if bars and latest["close_t"] == bars[-1]["t"] + TF_SEC[latest["tf"]]:
            current = latest["signal"]
    return {
        "signals": all_signals,
        "by_tf": by_tf,
        "summary": {
            "family": "BOS", "signal": current, "latest_signal": latest,
            "rules": [rule.__dict__ for rule in rules],
            "note": ("Direct BOS pada candle tertutup; CHoCH tidak entry langsung. "
                     "Layer terpisah dan tidak mengubah SMC canonical."),
        },
    }


def _sma(values, length):
    out, total = [None] * len(values), 0.0
    for i, value in enumerate(values):
        total += value
        if i >= length:
            total -= values[i - length]
        if i + 1 >= length:
            out[i] = total / length
    return out


def _ema(values, length):
    if not values:
        return []
    alpha = 2.0 / (length + 1.0)
    out, prev = [], float(values[0])
    for value in values:
        prev = alpha * float(value) + (1.0 - alpha) * prev
        out.append(prev)
    return out


def _lwma(values, length):
    out = [None] * len(values)
    den = length * (length + 1) / 2
    for i in range(length - 1, len(values)):
        out[i] = sum(values[i - length + 1 + j] * (j + 1) for j in range(length)) / den
    return out


def _std(values, mean, length, i):
    return math.sqrt(sum((values[j] - mean) ** 2 for j in range(i - length + 1, i + 1)) / length)


def _atr(bars, length=14):
    out, trs, total = [], [], 0.0
    for i, bar in enumerate(bars):
        pc = bars[i - 1]["c"] if i else bar["o"]
        tr = max(bar["h"] - bar["l"], abs(bar["h"] - pc), abs(bar["l"] - pc))
        trs.append(tr); total += tr
        if len(trs) > length:
            total -= trs[-length - 1]
        out.append(total / min(len(trs), length))
    return out


def build_bbma(symbol, tf, bars, digits):
    if not bars:
        return {"lines": {}, "signals": [], "summary": {"family": "BBMA", "signal": "WAIT", "setup": None}}
    closes = [float(b["c"]) for b in bars]
    highs = [float(b["h"]) for b in bars]
    lows = [float(b["l"]) for b in bars]
    mid = _sma(closes, 20)
    upper, lower = [None] * len(bars), [None] * len(bars)
    for i, mean in enumerate(mid):
        if mean is not None:
            sd = _std(closes, mean, 20, i)
            upper[i], lower[i] = mean + 2 * sd, mean - 2 * sd
    ema50 = _ema(closes, 50)
    ma5h, ma10h = _lwma(highs, 5), _lwma(highs, 10)
    ma5l, ma10l = _lwma(lows, 5), _lwma(lows, 10)
    atrs = _atr(bars)
    signals, prev_setup = [], None
    current_setup = None
    start = max(50, len(bars) - 1500)
    for i in range(start, len(bars)):
        if any(x is None for x in (mid[i], upper[i], lower[i], ma5h[i], ma10h[i], ma5l[i], ma10l[i])):
            continue
        b = bars[i]
        setup = side = None
        if b["c"] > upper[i] and ma5h[i] > upper[i] and b["c"] > b["o"]:
            setup, side = "Momentum Buy", "BUY"
        elif b["c"] < lower[i] and ma5l[i] < lower[i] and b["c"] < b["o"]:
            setup, side = "Momentum Sell", "SELL"
        elif b["l"] <= lower[i] and ma5l[i] < lower[i] and b["c"] > b["o"]:
            setup, side = "Extreme Buy", "BUY"
        elif b["h"] >= upper[i] and ma5h[i] > upper[i] and b["c"] < b["o"]:
            setup, side = "Extreme Sell", "SELL"
        elif ma5l[i] > ema50[i] and ma10l[i] > ema50[i] and b["l"] <= max(ma5l[i], ma10l[i]) and b["c"] > ma5l[i]:
            setup, side = "Reentry Buy", "BUY"
        elif ma5h[i] < ema50[i] and ma10h[i] < ema50[i] and b["h"] >= min(ma5h[i], ma10h[i]) and b["c"] < ma5h[i]:
            setup, side = "Reentry Sell", "SELL"
        current_setup = setup if i == len(bars) - 1 else current_setup
        # One event per transition; repeated candles in the same state are not duplicated.
        if not setup or setup == prev_setup:
            prev_setup = setup
            continue
        prev_setup = setup
        entry = float(b["c"])
        lo = min(x["l"] for x in bars[max(0, i - 9):i + 1])
        hi = max(x["h"] for x in bars[max(0, i - 9):i + 1])
        sl = lo - 0.10 * atrs[i] if side == "BUY" else hi + 0.10 * atrs[i]
        risk = entry - sl if side == "BUY" else sl - entry
        if risk <= _EPS:
            continue
        rr = 2.0
        signals.append({
            "id": f"BBMA_{tf}:{side}:{int(b['t'])}:{setup}", "strategy": f"BBMA_{tf}",
            "family": "BBMA", "status_label": "experimental", "symbol": symbol, "tf": tf,
            "dir": "bull" if side == "BUY" else "bear", "signal": side, "setup": setup,
            "t": int(b["t"]), "close_t": int(b["t"]) + TF_SEC[tf],
            "entry": _round(entry, digits), "sl": _round(sl, digits),
            "tp1": _round(entry + (risk if side == "BUY" else -risk), digits),
            "tp2": _round(entry + (rr * risk if side == "BUY" else -rr * risk), digits),
            "risk": _round(risk, digits), "rr": rr, "model": f"BBMA {setup}",
            "execution": "closed_candle_mid",
        })
    line = lambda arr: [None if value is None else _round(value, digits) for value in arr]  # noqa: E731
    last = len(bars) - 1
    current_signal = "WAIT"
    if current_setup:
        current_signal = "BUY" if "Buy" in current_setup else "SELL"
    summary = {
        "family": "BBMA", "tf": tf, "signal": current_signal, "setup": current_setup,
        "trend": "BUY" if ema50[last] < mid[last] else "SELL" if ema50[last] > mid[last] else "NEUTRAL",
        "values": {"bb_upper": _round(upper[last], digits), "bb_mid": _round(mid[last], digits),
                   "bb_lower": _round(lower[last], digits), "ema50": _round(ema50[last], digits)},
        "note": "BBMA bersifat eksperimental dan belum tervalidasi OOS seperti kandidat BOS.",
    }
    return {
        "lines": {"bb_upper": line(upper), "bb_mid": line(mid), "bb_lower": line(lower),
                  "ema50": line(ema50), "ma5_high": line(ma5h), "ma10_high": line(ma10h),
                  "ma5_low": line(ma5l), "ma10_low": line(ma10l)},
        "signals": signals[-500:], "summary": summary,
    }


def build_strategy_bundle(symbol, tfs, closed, digits):
    bos = build_bos(symbol, tfs, closed, digits)
    charts, all_signals = {}, list(bos["signals"])
    bbma_summary = {}
    for tf, bars in closed.items():
        charts[tf] = {"bos": {"signals": bos["by_tf"].get(tf, [])}}
        if tf in BBMA_TFS:
            bbma = build_bbma(symbol, tf, bars, digits)
            charts[tf]["bbma"] = bbma
            bbma_summary[tf] = bbma["summary"]
            all_signals.extend(bbma["signals"])
        else:
            charts[tf]["bbma"] = {"lines": {}, "signals": [], "summary": {"family": "BBMA", "signal": "WAIT", "tf": tf}}
    return {
        "charts": charts, "signals": sorted(all_signals, key=lambda x: x["close_t"]),
        "summary": {
            "smc": {"family": "SMC", "signal": "ANALYSIS", "note": "Fakta canonical; keputusan BUY/SELL tidak dibuat pada mode SMC."},
            "bos": bos["summary"],
            "bbma": {"family": "BBMA", "timeframes": bbma_summary, "note": "Eksperimental; bukan hasil validasi OOS BOS."},
        },
    }


def fixed_outcome(signal, bars):
    """Fixed-R result used by the BOS/BBMA paper journal.

    A same-candle SL/TP collision is scored as LOSS (conservative).  Bars must
    begin at or after the signal close, so the entry candle is never reused.
    """
    bull = signal["dir"] == "bull"
    sl, tp = float(signal["sl"]), float(signal["tp2"])
    out = {"status": "OPEN", "result_r": None, "exit_t": None, "ambig": False, "outcome_version": 1}
    for bar in bars:
        stop = bar["l"] <= sl if bull else bar["h"] >= sl
        win = bar["h"] >= tp if bull else bar["l"] <= tp
        if stop:
            out.update(status="LOSS", result_r=-1.0, exit_t=bar["t"], ambig=bool(win))
            break
        if win:
            out.update(status="WIN", result_r=float(signal["rr"]), exit_t=bar["t"])
            break
    return out


def _after(bars, timestamp):
    lo, hi = 0, len(bars)
    while lo < hi:
        mid = (lo + hi) // 2
        if bars[mid]["t"] < timestamp:
            lo = mid + 1
        else:
            hi = mid
    return bars[lo:]


def strategy_stats(rows):
    done = [r for r in rows if r.get("status") in ("WIN", "LOSS") and r.get("result_r") is not None]
    wins = [r for r in done if r["result_r"] > 0]
    gross_win = sum(r["result_r"] for r in wins)
    gross_loss = -sum(r["result_r"] for r in done if r["result_r"] < 0)
    eq = peak = max_dd = 0.0
    losing = max_losing = 0
    for row in sorted(done, key=lambda x: (x.get("exit_t") or 0, x["close_t"])):
        eq += float(row["result_r"])
        peak = max(peak, eq); max_dd = max(max_dd, peak - eq)
        losing = losing + 1 if row["result_r"] < 0 else 0
        max_losing = max(max_losing, losing)
    net = gross_win - gross_loss
    return {
        "total": len(rows), "closed": len(done), "open": len(rows) - len(done),
        "win": len(wins), "loss": len(done) - len(wins),
        "winrate": round(100 * len(wins) / len(done), 2) if done else None,
        "net_r": round(net, 2), "expectancy_r": round(net / len(done), 3) if done else None,
        "profit_factor": round(gross_win / gross_loss, 3) if gross_loss else None,
        "max_drawdown_r": round(max_dd, 2), "max_losing_streak": max_losing,
    }


class StrategyJournal:
    def __init__(self, store_dir, symbol):
        self.symbol = symbol
        self.path = os.path.join(store_dir, "strategy_journal", f"{symbol}.json")
        try:
            with open(self.path, encoding="utf-8") as handle:
                data = json.load(handle)
        except (OSError, ValueError):
            data = {}
        self.signals = data.get("signals", {})

    def merge(self, signals, now):
        new = []
        for signal in signals:
            if signal["id"] in self.signals:
                continue
            rec = dict(signal)
            sec = TF_SEC.get(rec.get("tf"), 900)
            rec["first_seen"] = now
            rec["source"] = "paper" if rec["close_t"] >= now - 2 * sec else "historical"
            rec.update(fixed_outcome(rec, []))
            self.signals[rec["id"]] = rec
            new.append(rec)
        return new

    def update(self, bars_by_tf):
        for rec in self.signals.values():
            if rec.get("status") != "OPEN":
                continue
            bars = bars_by_tf.get(rec.get("tf")) or []
            if bars and bars[0]["t"] <= rec["close_t"]:
                rec.update(fixed_outcome(rec, _after(bars, rec["close_t"])))

    def save(self):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        with open(self.path, "w", encoding="utf-8") as handle:
            json.dump({"signals": self.signals}, handle, ensure_ascii=False, separators=(",", ":"))

    def public(self, now):
        rows = sorted(self.signals.values(), key=lambda x: x["close_t"])
        groups = {}
        for row in rows:
            groups.setdefault(row["strategy"], []).append(row)
        return {
            "symbol": self.symbol, "updated_ts": now, "execution_model": "closed OHLC midpoint; same-bar ambiguity = LOSS; spread/slippage not available",
            "signals": rows,
            "stats": {
                "all": strategy_stats(rows),
                "historical": strategy_stats([r for r in rows if r.get("source") == "historical"]),
                "paper": strategy_stats([r for r in rows if r.get("source") == "paper"]),
                "by_strategy": {key: strategy_stats(value) for key, value in sorted(groups.items())},
            },
        }
