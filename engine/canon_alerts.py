"""Notifikasi Telegram otomatis dari FAKTA SMC canonical (v27).

PENTING
- Modul ini HANYA MEMBACA hasil engine canonical yang sudah ada di ``pair["tf"][TF]["smc"]``
  (struktur, MSS/CISD, status sweep Range Box, Turtle Soup, FVG/OB aktif). Tidak ada
  perhitungan SMC ulang dan tidak ada keputusan BUY/SELL.
- Status "sudah dikirim" disimpan di ``private_state.json`` (branch data) -> tidak ada notif ganda.
- Run pertama setelah dipasang (atau pair/TF baru) hanya MENCATAT kondisi awal tanpa mengirim
  apa pun, supaya Telegram tidak dibanjiri kejadian lama.

Variable GitHub (semua opsional):
  CANON_ALERT_ENABLED   true (bawaan) / false
  CANON_ALERT_TFS       M15,H1,H4   TF yang dipantau untuk STRUCTURE/MSS/CISD/SWEEP/TURTLE
  CANON_ALERT_POI_TFS   H1,H4       TF zona FVG/OB untuk notifikasi "harga masuk POI"
  CANON_ALERT_TYPES     STRUCTURE,MSS,CISD,SWEEP,TURTLE,POI
  CANON_ALERT_SYMBOLS   kosong = semua pair
  CANON_ALERT_MAX_MSG   12          maks pesan Telegram per run (1 pesan = 1 pair)
"""
from __future__ import annotations

import os

ALL_TYPES = ("STRUCTURE", "MSS", "CISD", "SWEEP", "TURTLE", "POI")
SWEEP_STATUSES = ("wick_sweep", "reclaim_sweep")
ACTIVE_OB = ("unmitigated", "tapped")
FRESH_AGE = 1          # MSS/CISD/sweep dianggap "baru" bila umur <= 1 candle tertutup


def _list(name, default):
    raw = os.getenv(name, "")
    raw = raw if raw.strip() else default
    return [x.strip().upper() for x in raw.replace(";", ",").split(",") if x.strip()]


def settings():
    enabled = os.getenv("CANON_ALERT_ENABLED", "true").strip().lower() not in ("false", "0", "no", "off")
    types = [t for t in _list("CANON_ALERT_TYPES", ",".join(ALL_TYPES)) if t in ALL_TYPES]
    try:
        max_msg = max(1, int(os.getenv("CANON_ALERT_MAX_MSG", "12") or 12))
    except ValueError:
        max_msg = 12
    return {
        "enabled": enabled,
        "tfs": _list("CANON_ALERT_TFS", "M15,H1,H4"),
        "poi_tfs": _list("CANON_ALERT_POI_TFS", "H1,H4"),
        "types": types,
        "symbols": _list("CANON_ALERT_SYMBOLS", ""),
        "max_msg": max_msg,
    }


def _fmt(v, d):
    try:
        return f"{float(v):,.{d}f}"
    except (TypeError, ValueError):
        return str(v)


def _dir_word(direction):
    return "Bullish" if str(direction).upper().startswith("BULL") else "Bearish"


def _icon(direction):
    return "🟢" if str(direction).upper().startswith("BULL") else "🔴"


def _short_class(value):
    return str(value or "-").split("/")[0]


def scan_pair(sym, pair, mem, cfg):
    """Kembalikan (daftar baris pesan, memori baru) untuk satu pair. Fungsi murni (mudah dites)."""
    d = pair.get("digits", 2)
    price = pair.get("price")
    lines = []
    new_mem = {"tf": {}, "poi": list(mem.get("poi", []))}
    old_tf = mem.get("tf", {})
    seeded = "tf" in mem                      # False = pair baru -> catat saja, jangan kirim
    poi_sent = set(new_mem["poi"])
    types = set(cfg["types"])

    for tf in cfg["tfs"]:
        snap = ((pair.get("tf") or {}).get(tf) or {}).get("smc")
        prev = old_tf.get(tf)
        if not snap:
            if prev is not None:
                new_mem["tf"][tf] = prev
            continue
        rb = snap.get("range_box") or {}
        cur = {
            "cls": snap.get("structure_class"),
            "mss": None, "cisd": None,
            "ts": snap.get("turtle_soup"),
            "sw": list((prev or {}).get("sw", [])),
        }
        for key in ("mss", "cisd"):
            sig = snap.get(key)
            if sig:
                cur[key] = f"{sig.get('direction')}|{sig.get('level')}"
        fire = seeded and prev is not None

        if fire and "STRUCTURE" in types and prev.get("cls") and cur["cls"] and prev["cls"] != cur["cls"]:
            lines.append(f"🧭 <b>{tf}</b> struktur berubah: {_short_class(prev['cls'])} → <b>{_short_class(cur['cls'])}</b>")
        for key, label in (("mss", "MSS"), ("cisd", "CISD")):
            sig = snap.get(key)
            if not (fire and label in types and sig and cur[key] != prev.get(key)):
                continue
            if int(sig.get("age", 99) or 0) > FRESH_AGE:
                continue
            extra = " +FVG" if sig.get("with_fvg") else ""
            lines.append(f"{_icon(sig.get('direction'))} <b>{tf}</b> {label} {_dir_word(sig.get('direction'))} "
                         f"@ {_fmt(sig.get('level'), d)}{extra}")
        for side, lvl_key, st_key, age_key in (("High", "high", "high_status", "high_sweep_age"),
                                               ("Low", "low", "low_status", "low_sweep_age")):
            status, age, lvl = rb.get(st_key), rb.get(age_key), rb.get(lvl_key)
            if status not in SWEEP_STATUSES or lvl is None:
                continue
            sid = f"{side}|{lvl}"
            if sid in cur["sw"]:
                continue
            cur["sw"].append(sid)
            if fire and "SWEEP" in types and age is not None and int(age) <= FRESH_AGE:
                kind = "reclaim sweep" if status == "reclaim_sweep" else "wick sweep"
                pool = "BSL" if side == "High" else "SSL"
                lines.append(f"🧹 <b>{tf}</b> Range {side} ({pool}) {_fmt(lvl, d)} terkena {kind}")
        cur["sw"] = cur["sw"][-20:]
        if fire and "TURTLE" in types and cur["ts"] and cur["ts"] != prev.get("ts"):
            lines.append(f"🐢 <b>{tf}</b> Turtle Soup: {cur['ts']}")
        new_mem["tf"][tf] = cur

    # Harga masuk zona FVG/OB aktif (sekali per zona)
    if price is not None:
        for tf in cfg["poi_tfs"]:
            snap = ((pair.get("tf") or {}).get(tf) or {}).get("smc") or {}
            zones = [("FVG", z) for z in snap.get("fvgs") or [] if not z.get("filled") and not z.get("inverted")]
            zones += [("OB", z) for z in snap.get("order_blocks") or [] if z.get("status") in ACTIVE_OB]
            for kind, z in zones:
                zid = f"{tf}|{z.get('id')}"
                lo, hi = z.get("bottom"), z.get("top")
                if lo is None or hi is None or zid in poi_sent or not (lo <= price <= hi):
                    continue
                poi_sent.add(zid)
                new_mem["poi"].append(zid)
                if seeded and "POI" in types:
                    lines.append(f"🎯 <b>{tf}</b> harga masuk {('Bull' if z.get('dir') == 'bull' else 'Bear')} {kind} "
                                 f"{_fmt(lo, d)} – {_fmt(hi, d)}")
    new_mem["poi"] = new_mem["poi"][-300:]
    return lines, new_mem


def build_message(sym, pair, lines, dashboard_url):
    d = pair.get("digits", 2)
    head = f"<b>SMC ALERT · {sym}</b> · harga {_fmt(pair.get('price'), d)}"
    body = "\n".join(lines)
    link = f"\n🌐 {dashboard_url.rstrip('/')}/terminal.html" if dashboard_url else ""
    return f"{head}\n{body}\n<i>Fakta canonical engine, bukan sinyal BUY/SELL.</i>{link}"


def run(engine, pairs, send, dashboard_url=""):
    """Dipanggil Engine.run() setelah semua pair dianalisis. Tidak pernah melempar error ke engine."""
    cfg = settings()
    store = engine.p.setdefault("canon_alerts", {})
    summary = {"enabled": cfg["enabled"], "tfs": cfg["tfs"], "poi_tfs": cfg["poi_tfs"],
               "types": cfg["types"], "sent": 0, "failed": 0, "events": 0}
    if not cfg["enabled"]:
        return summary
    outbox = []
    for sym, pair in pairs.items():
        if cfg["symbols"] and sym not in cfg["symbols"]:
            continue
        if sym in engine.errors:                     # data pair ini gagal diperbarui -> jangan bandingkan
            continue
        lines, mem = scan_pair(sym, pair, store.get(sym, {}), cfg)
        store[sym] = mem
        if lines:
            summary["events"] += len(lines)
            outbox.append((sym, build_message(sym, pair, lines, dashboard_url)))
    for sym, text in outbox[:cfg["max_msg"]]:
        ok, err = send(text)
        q = {"text": text, "key": f"CANON:{sym}:{engine.now}", "sym": sym, "attempts": 1, "created": engine.now}
        if ok:
            summary["sent"] += 1
            engine.tg_sent = getattr(engine, "tg_sent", 0) + 1
            engine.p["tg_last_ok_ts"] = engine.now
        else:
            summary["failed"] += 1
            engine.tg_fail = getattr(engine, "tg_fail", 0) + 1
            engine.p["tg_last_err"], engine.p["tg_last_err_ts"] = err, engine.now
        try:
            import telegram_notify
            ids = [i for i in (telegram_notify.LAST.get("ids") or []) if i] if ok else []
            engine._tg_log(q, "SENT" if ok else "FAILED", err, ids)
        except Exception:                            # noqa: BLE001 – log tidak boleh menggagalkan run
            pass
    summary["dropped"] = max(0, len(outbox) - cfg["max_msg"])
    return summary
