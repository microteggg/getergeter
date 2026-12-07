"""Adapter dashboard untuk mesin fakta SMC/ICT canonical ``smc_prompt``.

PENTING:
- Modul di ``engine/smc_prompt/`` adalah salinan verbatim dari paket acuan dan
  tidak diubah. Adapter ini saja yang menerjemahkan kontrak dataclass canonical
  ke JSON dashboard.
- Adapter tidak menentukan BUY/SELL dan tidak memanggil layanan AI.
- Prompt Jinja2 tetap dirender agar siap diperiksa/disalin saat fitur AI nanti
  sudah matang.
"""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from enum import Enum
import json
import os
from pathlib import Path
from typing import Any

import config as engine_config
from resample import TF_SEC
from smc_prompt import config as scfg
from smc_prompt.errors import SmcPromptError
from smc_prompt.models import Candle, FVGDirection, StructureClass
from smc_prompt.quarterly_theory import extract_qt_price_context, format_qt_context_block
from smc_prompt.structure_analyzer import analyze
from smc_prompt.template_renderer import build_payload, render

TF_TO_INTERVAL = {
    "M1": "1m", "M5": "5m", "M15": "15m", "H1": "1h",
    "H4": "4h", "D": "1d", "W": "1w",
}
INTERVAL_TO_TF = {v: k for k, v in TF_TO_INTERVAL.items()}


def _jsonable(value: Any) -> Any:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, tuple):
        return [_jsonable(x) for x in value]
    if isinstance(value, list):
        return [_jsonable(x) for x in value]
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    return value


def _ts(moment: datetime) -> int:
    return int(moment.astimezone(timezone.utc).timestamp())


def bars_to_candles(bars: list[dict], tf: str) -> list[Candle]:
    """Terjemahkan candle dashboard tertutup menjadi kontrak Candle canonical."""
    step = TF_SEC[tf]
    out: list[Candle] = []
    for b in bars:
        opened = datetime.fromtimestamp(int(b["t"]), timezone.utc)
        out.append(Candle(
            open_time=opened,
            open=Decimal(str(b["o"])),
            high=Decimal(str(b["h"])),
            low=Decimal(str(b["l"])),
            close=Decimal(str(b["c"])),
            volume=Decimal(str(b.get("v", 0) or 0)),
            close_time=opened + timedelta(seconds=step),
            is_closed=True,
        ))
    return out


def _dir(direction: FVGDirection) -> str:
    return "bull" if direction is FVGDirection.BULLISH else "bear"


def _structure_dir(value: StructureClass) -> str | None:
    if value is StructureClass.BULLISH:
        return "bull"
    if value is StructureClass.BEARISH:
        return "bear"
    return None


def serialize_analysis(result) -> dict:
    """Ringkasan JSON yang tetap memakai hasil objek canonical tanpa hitung ulang."""
    swings = [{
        "index": s.index, "t": _ts(s.open_time), "price": float(s.price),
        "type": s.type.value, "status": s.status, "sweep_age": s.sweep_age_candles,
    } for s in result.swings[-60:]]
    fvgs = [{
        "id": f"SMC:FVG:{f.index}:{f.birth_time.isoformat()}",
        "index": f.index, "created": f.index, "t": _ts(f.birth_time),
        "dir": _dir(f.direction), "direction": f.direction.value,
        "bottom": float(f.lower), "top": float(f.upper), "mid": float(f.ce),
        "lower": float(f.lower), "upper": float(f.upper), "ce": float(f.ce),
        "filled": f.filled, "mitigated_index": f.mitigated_index,
        "inverted": f.inverted, "inverted_index": f.inverted_index,
        "status": "inverted" if f.inverted else "filled" if f.filled else "unfilled",
        "end_i": f.mitigated_index if f.filled else None,
        "kind": "FVG", "is_ifvg": f.inverted, "scope": "canonical", "context": True,
    } for f in result.fvgs[-80:]]
    obs = [{
        "id": f"SMC:OB:{o.index}:{o.birth_time.isoformat()}",
        "index": o.index, "created": o.index, "t": _ts(o.birth_time),
        "dir": _dir(o.direction), "direction": o.direction.value,
        "bottom": float(o.lower), "top": float(o.upper), "mid": float(o.mt),
        "lower": float(o.lower), "upper": float(o.upper), "mt": float(o.mt),
        "status": "invalid" if o.status == "invalidated" else o.status,
        "canonical_status": o.status, "invalidated_index": o.invalidated_index,
        "is_breaker": o.is_breaker, "is_mitigation": o.is_mitigation,
        "breaker_mitigated": o.breaker_mitigated,
        "end_i": o.invalidated_index, "kind": "OB",
        "scope": "canonical", "context": True,
    } for o in result.order_blocks[-80:]]
    bprs = [{
        "index": z.index, "t": _ts(z.birth_time), "bottom": float(z.lower),
        "top": float(z.upper), "ce": float(z.ce), "filled": z.filled,
    } for z in result.bprs[-30:]]
    gaps = [{
        "kind": g.kind, "index": g.index, "t": _ts(g.birth_time),
        "bottom": float(g.lower), "top": float(g.upper), "ce": float(g.ce),
        "filled": g.filled,
    } for g in (result.opening_gaps + result.volume_imbalances)[-30:]]
    rb = result.range_box
    range_box = None if rb is None else {
        "low": float(rb.low), "high": float(rb.high), "eq": float(rb.eq),
        "position_pct": float(rb.position_pct), "zone": rb.zone,
        "width_pct": float(rb.width_pct),
        "width_atr": float(rb.width_atr) if rb.width_atr is not None else None,
        "is_too_narrow": rb.is_too_narrow, "high_touches": rb.high_touches,
        "low_touches": rb.low_touches, "high_status": rb.high_status,
        "low_status": rb.low_status, "high_sweep_age": rb.high_sweep_age,
        "low_sweep_age": rb.low_sweep_age,
    }
    vol = result.volatility
    volume = result.volume
    ref = result.reference_facts
    return {
        "engine": "smc-prompt canonical 0.1.0",
        "timeframe": result.timeframe,
        "structure_class": result.structure_class.value,
        "structure_dir": _structure_dir(result.structure_class),
        "market_regime": result.market_regime.value,
        "atr14": float(result.atr) if result.atr is not None else None,
        "closed_count": result.closed_count,
        "candle_count": result.candle_count,
        "volatility": None if vol is None else {"ratio": float(vol.ratio), "state": vol.state},
        "volume": None if volume is None else {
            "relative": float(volume.relative), "spike": volume.is_spike,
            "mean": float(volume.mean) if volume.mean is not None else None,
            "last": float(volume.last) if volume.last is not None else None,
            "window": volume.window,
        },
        "range_box": range_box,
        "reference": None if ref is None else {
            "recent_high": ref.recent_high, "recent_low": ref.recent_low,
            "nearest_high": ref.nearest_high, "nearest_low": ref.nearest_low,
            "window_high": ref.window_high, "window_low": ref.window_low,
            "dealing_range": ref.dealing_range_summary, "ote_sd": ref.ote_sd_summary,
        },
        "swings": swings,
        "equal_highs": [{"price": float(x.price), "count": x.count} for x in result.equal_highs],
        "equal_lows": [{"price": float(x.price), "count": x.count} for x in result.equal_lows],
        "fvgs": fvgs, "order_blocks": obs, "bprs": bprs, "opening_gaps": gaps,
        "turtle_soup": result.turtle_soup_signal,
        "cisd": _jsonable(result.cisd_signal.__dict__) if result.cisd_signal else None,
        "mss": _jsonable(result.mss_signal.__dict__) if result.mss_signal else None,
    }


def _compat_events(snapshot: dict, bars: list[dict]) -> list[dict]:
    """Event ringkas untuk overlay UI; isinya langsung dari CISD/MSS canonical."""
    out: list[dict] = []
    n = len(bars)
    for key in ("cisd", "mss"):
        sig = snapshot.get(key)
        if not sig:
            continue
        idx = max(0, n - 1 - int(sig.get("age", 0)))
        direction = "bull" if sig.get("direction") == "BULLISH" else "bear"
        out.append({
            "id": f"SMC:{key.upper()}:{idx}:{sig.get('level')}", "index": idx,
            "t": bars[idx]["t"] if bars else 0, "from_t": bars[idx]["t"] if bars else 0,
            "type": "CHoCH" if key == "mss" else "CISD", "label": key.upper(),
            "dir": direction, "level": sig.get("level"), "scope": "swing",
            "displacement": bool(sig.get("with_fvg")),
        })
    return out


def apply_to_dashboard(base: dict, snapshot: dict | None, bars: list[dict], error: str | None = None) -> dict:
    """Pasang hasil canonical ke skema lama tanpa mengubah modul canonical."""
    base["smc"] = snapshot
    base["smc_error"] = error
    base["signal"] = "ANALYSIS"
    base["setup"] = None
    base["setups"] = []
    base["_setups"] = {}
    base["_on"] = []
    base["checklist"] = []
    base["zones"] = []
    if not snapshot:
        base["reason"] = error or "Analisis canonical belum tersedia."
        return base

    direction = snapshot["structure_dir"]
    base.update(
        enough=True,
        trend=snapshot["structure_class"],
        structure=direction,
        swing_structure=direction,
        internal_structure=None,
        atr=snapshot["atr14"],
        atr14=snapshot["atr14"],
        reason=(f"Fakta canonical: {snapshot['structure_class']} · "
                f"regime {snapshot['market_regime']}. Keputusan BUY/SELL tidak dibuat tanpa AI."),
        events=_compat_events(snapshot, bars),
        sweeps=[],
        liquidity=[], liquidity_done=[], pd_zones=[], strong_weak=[],
        fvg=[x for x in snapshot["fvgs"] if not x["filled"] and not x["inverted"]],
        fvg_mit=[x for x in snapshot["fvgs"] if x["filled"] or x["inverted"]],
        ob=[x for x in snapshot["order_blocks"] if x["status"] != "invalid"],
        ob_mit=[x for x in snapshot["order_blocks"] if x["status"] == "invalid"],
    )
    rb = snapshot.get("range_box")
    base["dealing_range"] = None if not rb else {
        "bottom": rb["low"], "top": rb["high"], "mid": rb["eq"],
        "width": rb["high"] - rb["low"],
    }
    return base


def _provider_config(symbol: str, market: str):
    provider = scfg.PROVIDER_BINANCE if market == "crypto" else scfg.PROVIDER_TWELVEDATA
    cfg = scfg.build_config(symbol, preset=os.getenv("SMC_PRESET", scfg.DEFAULT_PRESET))
    return replace(cfg, provider=provider, volume_available=(market == "crypto"))


def analyze_symbol(
    symbol: str,
    market: str,
    closed: dict[str, list[dict]],
    current_price: float,
    now_ts: int,
    site_dir: str,
) -> dict:
    """Analisis semua TF, bangun konteks Quarterly Theory, lalu render prompt.

    Tidak ada panggilan jaringan dan tidak ada panggilan AI di fungsi ini.
    """
    cfg = _provider_config(symbol, market)
    analyses: dict[str, Any] = {}
    candles: dict[str, list[Candle]] = {}
    public: dict[str, dict | None] = {}
    errors: dict[str, str] = {}

    role_limits = {
        INTERVAL_TO_TF[cfg.htf_interval]: cfg.htf_fetch_limit,
        INTERVAL_TO_TF[cfg.mtf_interval]: cfg.mtf_fetch_limit,
        INTERVAL_TO_TF[cfg.ltf_interval]: cfg.ltf_fetch_limit,
    }
    role_requested = {
        INTERVAL_TO_TF[cfg.htf_interval]: cfg.htf_candles,
        INTERVAL_TO_TF[cfg.mtf_interval]: cfg.mtf_candles,
        INTERVAL_TO_TF[cfg.ltf_interval]: cfg.ltf_candles,
    }
    for tf, rows in closed.items():
        interval = TF_TO_INTERVAL.get(tf)
        if not interval:
            continue
        # Sama seperti CLI: analisis memakai jumlah request + context buffer, bukan
        # seluruh rolling store dashboard. TF di luar preset memakai jendela 256.
        limit = role_limits.get(tf, 256)
        candles[tf] = bars_to_candles(rows[-limit:], tf)
        try:
            res, _, _ = analyze(
                candles[tf], timeframe=interval,
                requested=min(len(candles[tf]), role_requested.get(tf, 192)),
                current_price=Decimal(str(current_price)), config=cfg,
            )
            analyses[tf] = res
            public[tf] = serialize_analysis(res)
        except Exception as exc:  # satu TF tidak boleh menjatuhkan seluruh dashboard
            public[tf] = None
            errors[tf] = f"{exc.__class__.__name__}: {exc}"

    htf_tf = INTERVAL_TO_TF[cfg.htf_interval]
    mtf_tf = INTERVAL_TO_TF[cfg.mtf_interval]
    ltf_tf = INTERVAL_TO_TF[cfg.ltf_interval]
    prompt_rel = f"data/prompts/{symbol}.md"
    prompt_abs = Path(site_dir) / prompt_rel
    prompt_ready = False
    prompt_error = None
    qt_text = ""
    prompt_bytes = 0

    try:
        htf, mtf, ltf = analyses[htf_tf], analyses[mtf_tf], analyses[ltf_tf]
        generated = datetime.fromtimestamp(now_ts, timezone.utc)
        qt_ctx = extract_qt_price_context(
            generated, current_price=Decimal(str(current_price)),
            htf_candles=candles[htf_tf], mtf_candles=candles[mtf_tf], ltf_candles=candles[ltf_tf],
            htf_interval=cfg.htf_interval, mtf_interval=cfg.mtf_interval, ltf_interval=cfg.ltf_interval,
            htf_atr=htf.atr, mtf_turtle_soup=mtf.turtle_soup_signal,
            ltf_turtle_soup=ltf.turtle_soup_signal, local_tz="Asia/Jakarta",
        )
        qt_text = format_qt_context_block(qt_ctx, price_format=cfg.price_format)
        payload = build_payload(
            symbol=symbol, generated_at=generated, current_price=Decimal(str(current_price)),
            htf=htf, mtf=mtf, ltf=ltf,
            htf_candles=candles[htf_tf], mtf_candles=candles[mtf_tf], ltf_candles=candles[ltf_tf],
            config=cfg,
        )
        provider_name = engine_config.source_label(symbol)
        rendered = render(payload, include_atr=cfg.include_atr, provider_name=provider_name,
                          qt_context_block=qt_text)
        prompt_abs.parent.mkdir(parents=True, exist_ok=True)
        prompt_abs.write_text(rendered.text, encoding="utf-8")
        prompt_bytes = len(rendered.text.encode("utf-8"))
        prompt_ready = True
    except (KeyError, SmcPromptError, Exception) as exc:
        # Prompt boleh belum siap ketika salah satu TF belum cukup. Analisis TF lain tetap diterbitkan.
        prompt_error = f"{exc.__class__.__name__}: {exc}"

    meta = {
        "engine": "smc-prompt canonical 0.1.0",
        "preset": cfg.preset or os.getenv("SMC_PRESET", scfg.DEFAULT_PRESET),
        "timeframes": {"htf": htf_tf, "mtf": mtf_tf, "ltf": ltf_tf},
        "analyses": public,
        "errors": errors,
        "quarterly_context": qt_text,
        "prompt": {
            "ready": prompt_ready, "path": prompt_rel if prompt_ready else None,
            "bytes": prompt_bytes, "error": prompt_error,
        },
        "ai": {
            "enabled": False,
            "status": "DISABLED_BY_DESIGN",
            "provider": None,
            "reason": "Fitur AI belum matang; tidak ada request AI dan tidak ada API key yang dibaca.",
        },
    }
    meta_path = Path(site_dir) / "data" / f"smc_{symbol}.json"
    meta_path.parent.mkdir(parents=True, exist_ok=True)
    meta_path.write_text(json.dumps(_jsonable(meta), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return meta
