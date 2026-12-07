"""RealMarketAPI (forex). HANYA file ini yang memakai kuota RealMarketAPI (1 panggilan = 1 request).
/candle  = candle terbaru (dipakai tiap run)
/history = riwayat per rentang waktu (dipakai backfill, maks 1000 candle per request)."""
from datetime import datetime, timezone
import requests

import config


def _num(d, *keys):
    for k in keys:
        if k in d and d[k] is not None:
            return float(d[k])
    raise KeyError(keys[0])


def _time(d):
    for k in ("openTime", "OpenTime", "time", "Time", "datetime"):
        if k in d and d[k]:
            v = d[k]
            if isinstance(v, (int, float)):
                return int(v / 1000 if v > 1e11 else v)
            dt = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return int(dt.timestamp())
    raise KeyError("openTime")


def parse_rows(payload):
    rows = payload
    if isinstance(payload, dict):
        for k in ("data", "Data", "candles", "result", "items"):
            if isinstance(payload.get(k), list):
                rows = payload[k]
                break
        else:
            rows = [payload]
    out = {}
    for r in rows or []:
        try:
            t = _time(r)
            out[t] = {"t": t, "o": _num(r, "openPrice", "OpenPrice", "open", "Open"),
                      "h": _num(r, "highPrice", "HighPrice", "high", "High"),
                      "l": _num(r, "lowPrice", "LowPrice", "low", "Low"),
                      "c": _num(r, "closePrice", "ClosePrice", "close", "Close")}
        except (KeyError, ValueError, TypeError):
            continue
    return [out[k] for k in sorted(out)]


def fetch_candles(symbol, timeframe, timeout=25):
    try:
        r = requests.get(f"{config.FOREX_BASE_URL}/candle", timeout=timeout,
                         params={"apiKey": config.REALMARKET_API_KEY, "symbolCode": symbol, "timeFrame": timeframe})
    except requests.RequestException as e:
        return [], f"Koneksi gagal: {e.__class__.__name__}"
    if r.status_code != 200:
        return [], f"HTTP {r.status_code}: {r.text[:160]}"
    try:
        rows = parse_rows(r.json())
    except ValueError:
        return [], "Respons bukan JSON"
    if not rows:
        return [], "Respons kosong / format tidak dikenali"
    return rows, None


def _iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def fetch_history(symbol, timeframe, start, end, page_size=1000, timeout=40):
    """Candle dengan start <= openTime < end. Return (rows, err, http_status)."""
    try:
        r = requests.get(f"{config.FOREX_BASE_URL}/history", timeout=timeout,
                         params={"ApiKey": config.REALMARKET_API_KEY, "SymbolCode": symbol, "TimeFrame": timeframe,
                                 "startTime": _iso(start), "endTime": _iso(end - 1), "pageSize": page_size})
    except requests.RequestException as e:
        return [], f"Koneksi gagal: {e.__class__.__name__}", 0
    if r.status_code != 200:
        return [], f"HTTP {r.status_code}: {r.text[:160]}", r.status_code
    try:
        rows = parse_rows(r.json())
    except ValueError:
        return [], "Respons bukan JSON", 200
    return [b for b in rows if start <= b["t"] < end], None, 200

# ======================= v26: Twelve Data (EURUSD, GBPUSD) =======================
# 1 panggilan /time_series = 1 kredit per simbol (outputsize 1-5000 tidak menambah kredit).
TD_INTERVAL = {"M5": "5min", "M15": "15min", "H1": "1h", "H4": "4h", "D": "1day", "W": "1week"}


def td_symbol(sym):
    """EURUSD -> EUR/USD (format Twelve Data)."""
    s = str(sym).upper()
    return f"{s[:3]}/{s[3:]}" if len(s) == 6 and s.isalpha() else s


def _td_time(v):
    s = str(v).strip()
    fmt = "%Y-%m-%d %H:%M:%S" if " " in s else "%Y-%m-%d"
    return int(datetime.strptime(s, fmt).replace(tzinfo=timezone.utc).timestamp())


def parse_td(payload):
    """Return (rows urut naik, err). Tidak pernah memuat API key di pesan error."""
    if not isinstance(payload, dict):
        return [], "Respons Twelve Data bukan objek JSON"
    if payload.get("status") == "error" or ("values" not in payload and payload.get("code") not in (None, 200)):
        return [], f"{payload.get('code', '')}: {str(payload.get('message', ''))[:140]}".strip(": ")
    out = {}
    for r in payload.get("values") or []:
        try:
            t = _td_time(r["datetime"])
            out[t] = {"t": t, "o": float(r["open"]), "h": float(r["high"]), "l": float(r["low"]), "c": float(r["close"])}
        except (KeyError, ValueError, TypeError):
            continue
    rows = [out[k] for k in sorted(out)]
    return rows, (None if rows else "Respons kosong / format tidak dikenali")


def fetch_twelvedata(symbol, interval, outputsize, end_date=None, timeout=30):
    """candle terbaru (urut naik). interval: 5min / 1h / ... Return (rows, err, http_status).
    Zona waktu dikunci UTC. Pesan error hanya nama kelas exception (URL berisi API key tidak pernah dicetak)."""
    params = {"symbol": td_symbol(symbol), "interval": interval, "outputsize": int(outputsize),
              "timezone": "UTC", "apikey": config.TWELVEDATA_API_KEY}
    if end_date:
        params["end_date"] = end_date
    try:
        r = requests.get(f"{config.TD_BASE_URL}/time_series", params=params, timeout=timeout)
    except requests.RequestException as e:
        return [], f"Koneksi gagal: {e.__class__.__name__}", 0
    try:
        js = r.json()
    except ValueError:
        return [], f"HTTP {r.status_code}: respons bukan JSON", r.status_code
    rows, err = parse_td(js)
    code = r.status_code if r.status_code != 200 else (js.get("code") if isinstance(js, dict) and js.get("status") == "error" else 200)
    if err and r.status_code != 200 and not str(err).startswith(str(r.status_code)):
        err = f"HTTP {r.status_code} {err}"
    return rows, err, code
