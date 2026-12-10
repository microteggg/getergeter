/* GETERGETER · Unified SMC/BOS/BBMA Quant Terminal v4
   - Hanya MENAMPILKAN hasil engine (state.json, chart_*.json, prompts/*.md). Tidak ada perhitungan SMC
     ulang di browser: FVG, OB, swing, range box, EQH/EQL, MSS/CISD semuanya dibaca dari engine canonical.
   - Data live crypto: Binance USDⓈ-M Futures (REST fapi + WebSocket /market & /public).
   - Indikator tambahan (Heikin Ashi, MA, VWAP, CVD, order book) murni tampilan, tidak memengaruhi engine. */
(function () {
  "use strict";

  // ============================================================ CONFIG
  const CFG = {
    FAPI: "https://fapi.binance.com/fapi/v1",
    FDATA: "https://fapi.binance.com/futures/data",
    FWS_MARKET: "wss://fstream.binance.com/market/stream",   // kline, aggTrade, markPrice, miniTicker, forceOrder
    FWS_PUBLIC: "wss://fstream.binance.com/public/stream",   // depth
    SAPI: "https://data-api.binance.vision/api/v3",
    SWS: "wss://data-stream.binance.vision/stream",
    POLL_MS: 45000,
    MAX_BARS: 6000,
  };
  const WIB = 7 * 3600;
  const TF_SEC = { M1: 60, M5: 300, M15: 900, H1: 3600, H4: 14400, D: 86400, W: 604800 };
  const TF_INT = { M1: "1m", M5: "5m", M15: "15m", H1: "1h", H4: "4h", D: "1d", W: "1w" };
  const TFS_CRYPTO = ["M1", "M5", "M15", "H1", "H4", "D", "W"];
  const TFS_FX = ["M5", "M15", "H1", "H4", "D", "W"];
  const AXW = 70, TIMEH = 22;
  const LS = {
    get(k, d) { try { const v = localStorage.getItem("gt_" + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("gt_" + k, JSON.stringify(v)); } catch (e) { /* penuh / private mode */ } },
  };

  // ============================================================ UTIL
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => (v == null || v === "" || !isFinite(+v) ? null : +v);
  function fx(v, d) {
    if (v == null || !isFinite(v)) return "-";
    return Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function autoDigits(p) { const a = Math.abs(p || 0); return a >= 1000 ? 2 : a >= 10 ? 3 : a >= 1 ? 4 : a >= 0.01 ? 5 : 7; }
  const fq = (v) => (v == null || !isFinite(v) ? "-" : Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + "M" : Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(1) + "K" : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(4));
  const usd = (x) => { if (x == null || !isFinite(x)) return "-"; const a = Math.abs(x); return a >= 1e9 ? "$" + (x / 1e9).toFixed(2) + "B" : a >= 1e6 ? "$" + (x / 1e6).toFixed(2) + "M" : a >= 1e3 ? "$" + (x / 1e3).toFixed(1) + "K" : "$" + x.toFixed(0); };
  function wib(t, mode) {
    if (!t) return "-";
    const d = new Date((t + WIB) * 1000), p = (n) => String(n).padStart(2, "0");
    const hm = p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()), dm = p(d.getUTCDate()) + "/" + p(d.getUTCMonth() + 1);
    if (mode === "d") return dm;
    if (mode === "s") return hm + ":" + p(d.getUTCSeconds());
    if (mode === "full") return dm + " " + hm;
    if (mode === "date") return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate());
    return hm;
  }
  async function getJSON(url, noBust) {
    const r = await fetch(noBust ? url : url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }
  function toast(text, cls) {
    const el = document.createElement("div");
    el.className = "toast" + (cls ? " " + cls : "");
    el.textContent = text;
    $("toasts").appendChild(el);
    setTimeout(() => el.remove(), cls === "alert" ? 12000 : 4500);
  }
  function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }

  // ============================================================ GLOBAL STATE
  const G = {
    st: null, lastTs: 0, panes: [], active: 0, layout: LS.get("layout", 1),
    layers: Object.assign({ fvg: true, ob: true, near: true, hist: false, range: true, eq: true, swings: true, events: true, vol: true, ma: false, vwap: false, alerts: true, signals: true }, LS.get("layers", {})),
    strategy: LS.get("strategy", "SMC"),
    tab: LS.get("tab", "ringkas"), live: {}, mini: {}, flow: null, alerts: LS.get("alerts", []), journal: LS.get("journal", []),
    replayPick: false, prompts: {}, colors: {},
  };
  const isCrypto = (sym) => !!(G.st && G.st.pairs[sym] && G.st.pairs[sym].market === "crypto");
  const pairOf = (sym) => (G.st && G.st.pairs[sym]) || null;
  const digitsOf = (sym, px) => { const p = pairOf(sym); return p && p.digits != null ? p.digits : autoDigits(px); };
  const AP = () => G.panes[G.active];

  function readColors() {
    G.colors = { bg: cssVar("--chart-bg"), grid: cssVar("--grid"), axis: cssVar("--axis"), fg: cssVar("--fg"), muted: cssVar("--muted"),
      up: cssVar("--up"), dn: cssVar("--dn"), acc: cssVar("--acc"), yel: cssVar("--yel"), org: cssVar("--org"), pur: cssVar("--pur"), line: cssVar("--line") };
  }

  // ============================================================ WEBSOCKET MANAGER (SUBSCRIBE/UNSUBSCRIBE)
  class Stream {
    constructor(url, name) { this.url = url; this.name = name; this.ws = null; this.subs = new Map(); this.open = false; this.tries = 0; this.pending = new Set(); this.pendingUn = new Set(); this.timer = 0; this.id = 1; this.lastMsg = 0; }
    on(stream, fn) {
      let set = this.subs.get(stream);
      if (!set) { set = new Set(); this.subs.set(stream, set); this.pending.add(stream); this.pendingUn.delete(stream); this.flushSoon(); }
      set.add(fn);
      this.ensure();
      return () => this.off(stream, fn);
    }
    off(stream, fn) {
      const set = this.subs.get(stream);
      if (!set) return;
      set.delete(fn);
      if (!set.size) { this.subs.delete(stream); this.pending.delete(stream); this.pendingUn.add(stream); this.flushSoon(); }
    }
    ensure() {
      if (this.ws || !this.subs.size) return;
      let ws;
      try { ws = new WebSocket(this.url); } catch (e) { this.retry(); return; }
      this.ws = ws;
      ws.onopen = () => { this.open = true; this.tries = 0; this.pending = new Set(this.subs.keys()); this.pendingUn.clear(); this.flush(); liveBadge(); };
      ws.onmessage = (ev) => {
        this.lastMsg = Date.now();
        let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (!m || !m.stream) return;
        const set = this.subs.get(m.stream);
        if (set) set.forEach((fn) => { try { fn(m.data); } catch (e) { console.warn(e); } });
      };
      ws.onerror = () => { };
      ws.onclose = () => { this.open = false; this.ws = null; liveBadge(); this.retry(); };
    }
    retry() {
      if (!this.subs.size) return;
      this.tries++;
      setTimeout(() => this.ensure(), Math.min(30000, 1000 * Math.pow(1.7, this.tries)));
    }
    flushSoon() { if (this.timer) return; this.timer = setTimeout(() => { this.timer = 0; this.flush(); }, 150); }
    flush() {
      if (!this.ws || !this.open) return;
      if (this.pendingUn.size) { this.ws.send(JSON.stringify({ method: "UNSUBSCRIBE", params: [...this.pendingUn], id: this.id++ })); this.pendingUn.clear(); }
      if (this.pending.size) {
        const all = [...this.pending]; this.pending.clear();
        for (let i = 0; i < all.length; i += 150) this.ws.send(JSON.stringify({ method: "SUBSCRIBE", params: all.slice(i, i + 150), id: this.id++ }));
      }
      if (!this.subs.size) { const w = this.ws; this.ws = null; this.open = false; w.onclose = null; w.close(); }
    }
  }
  const WS = { fut: new Stream(CFG.FWS_MARKET, "futures"), futPub: new Stream(CFG.FWS_PUBLIC, "futures-depth"), spot: new Stream(CFG.SWS, "spot") };
  function liveBadge() {
    const b = $("live-pill"), f = WS.fut.open, s = WS.spot.open;
    b.className = "pill " + (f || s ? "ok" : "warn");
    b.textContent = f ? "● LIVE Futures" : s ? "● LIVE Spot" : "◌ live offline";
    b.title = "Futures market: " + (f ? "terhubung" : "tidak") + " · Futures depth: " + (WS.futPub.open ? "terhubung" : "tidak") + " · Spot: " + (s ? "terhubung" : "tidak");
  }

  // ============================================================ DATA
  function unpackEngine(D) {
    if (D.v === 2) {
      const cols = D.cols;
      D.candles = D.rows.map((r) => { const k = {}; cols.forEach((c, j) => { if (c === "forming") k.forming = !!r[j]; else k[c] = r[j]; }); return k; });
      delete D.rows;
    }
    return D;
  }
  function parseKl(k) {
    return { t: Math.floor(k[0] / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], bv: +k[9], tc: +k[8] };
  }
  async function loadFutures(sym, tf, endMs) {
    const url = `${CFG.FAPI}/klines?symbol=${sym}&interval=${TF_INT[tf]}&limit=1000` + (endMs ? `&endTime=${endMs}` : "");
    const arr = await getJSON(url, true);
    const now = Date.now() / 1000;
    return arr.map(parseKl).map((k) => (k.t + TF_SEC[tf] > now ? Object.assign(k, { forming: true }) : k));
  }
  async function loadEngineChart(sym, tf) {
    return unpackEngine(await getJSON(`data/chart_${sym}_${tf}.json`));
  }

  // ============================================================ PANE
  let paneSeq = 0;
  function newPane(sym, tf) {
    const p = { id: ++paneSeq, sym, tf, src: null, type: LS.get("type", "candle"), candles: [], idx: new Map(), eng: null,
      view: { sp: 8, off: 6, ym: null }, hover: null, cross: false, loading: false, err: null, gen: 0, unsub: [], replay: null,
      older: false, noOlder: false, el: null, cv: null, ctx: null, W: 0, H: 0, dirty: true, Y: null, ha: null, haKey: "" };
    return p;
  }
  function srcFor(p) {
    if (!isCrypto(p.sym)) return "engine";
    const pref = LS.get("src_" + p.id, LS.get("src", "fut"));
    return pref === "engine" ? "engine" : "fut";
  }
  function buildPanes() {
    const box = $("panes");
    box.className = "panes l" + G.layout;
    const need = G.layout;
    const saved = LS.get("panes", null);
    while (G.panes.length < need) {
      const i = G.panes.length, s = saved && saved[i];
      const base = G.panes[0] || null;
      const sym = (s && pairOf(s.sym) && s.sym) || (base ? base.sym : firstSym());
      const deftf = ["M15", "H1", "H4", "D"][i] || "H1";
      const tf = (s && TF_SEC[s.tf] && s.tf) || (i === 0 ? "M15" : deftf);
      const p = newPane(sym, tf);
      if (s && s.type) p.type = s.type;
      G.panes.push(p);
    }
    while (G.panes.length > need) { const p = G.panes.pop(); stopPane(p); if (p.el) p.el.remove(); }
    if (G.active >= G.panes.length) G.active = 0;
    G.panes.forEach((p, i) => {
      if (!p.el) mountPane(p);
      p.el.classList.toggle("active", i === G.active);
      if (p.el.parentNode !== box || box.children[i] !== p.el) box.appendChild(p.el);
    });
    savePanes();
    requestAnimationFrame(() => G.panes.forEach(resizePane));
  }
  function savePanes() { LS.set("panes", G.panes.map((p) => ({ sym: p.sym, tf: p.tf, type: p.type }))); LS.set("layout", G.layout); }
  function firstSym() {
    const s = G.st ? Object.keys(G.st.pairs) : [];
    const want = LS.get("sym", null);
    if (want && s.includes(want)) return want;
    return s.find((x) => x === "BTCUSDT") || s[0] || "BTCUSDT";
  }
  function mountPane(p) {
    const el = document.createElement("div");
    el.className = "pane";
    el.innerHTML = `<canvas aria-label="Chart"></canvas><div class="pane-h"></div><div class="pane-leg"></div><div class="pane-msg" hidden></div>
      <div class="pane-tools"><button type="button" data-z="out" title="Zoom out">−</button><button type="button" data-z="in" title="Zoom in">+</button><button type="button" data-z="reset" title="Reset">⤢</button></div>`;
    p.el = el; p.cv = el.querySelector("canvas"); p.ctx = p.cv.getContext("2d");
    el.querySelector(".pane-tools").addEventListener("click", (e) => {
      const z = e.target.getAttribute("data-z"); if (!z) return;
      if (z === "in") zoomAt(p, 1.25, null); else if (z === "out") zoomAt(p, 0.8, null); else resetView(p);
    });
    el.addEventListener("pointerdown", () => setActive(G.panes.indexOf(p)), true);
    bindPointer(p);
    new ResizeObserver(() => resizePane(p)).observe(el);
  }
  function setActive(i) {
    if (i < 0 || i === G.active) return;
    G.active = i;
    G.panes.forEach((p, j) => p.el && p.el.classList.toggle("active", j === i));
    onActiveChanged();
  }
  function onActiveChanged() {
    const p = AP();
    $("sym-btn").textContent = p.sym + " ▾";
    LS.set("sym", p.sym);
     renderTfSeg(); renderTypeSeg(); renderSrcSeg(); renderStrategySeg(); renderWatch(); flowStart(p.sym); renderPanels();
    $("fp-link").href = `footprint.html?symbol=${encodeURIComponent(p.sym)}&src=${p.src === "fut" ? "futures" : "spot"}`;
    $("fp-link").hidden = !isCrypto(p.sym);
    $("replay-btn").classList.toggle("on", !!p.replay || G.replayPick);
    updateReplayBar();
  }
  function stopPane(p) { p.unsub.forEach((f) => f()); p.unsub = []; stopReplayTimer(p); }

  async function loadPane(p, keepView) {
    const gen = ++p.gen;
    stopPane(p);
    p.src = srcFor(p);
    p.loading = true; p.err = null; p.noOlder = false; p.older = false;
    if (!keepView) { p.replay = null; p.hover = null; }
    paneHeader(p); paneMsg(p, "Memuat " + p.sym + " " + p.tf + "…");
    let eng = null, cand = null;
    try { eng = await loadEngineChart(p.sym, p.tf); } catch (e) { eng = null; }
    if (gen !== p.gen) return;
    try {
      if (p.src === "fut") cand = await loadFutures(p.sym, p.tf);
      else cand = eng ? eng.candles : null;
      if (!cand || !cand.length) throw new Error(p.src === "fut" ? "Binance Futures tidak mengirim candle" : "chart engine belum tersedia");
    } catch (e) {
      if (gen !== p.gen) return;
      if (p.src === "fut" && eng && eng.candles && eng.candles.length) {     // fallback ke candle engine
        cand = eng.candles; p.src = "engine";
        toast(`${p.sym}: Futures gagal dimuat (${e.message}). Sementara memakai candle engine.`);
      } else {
        p.loading = false; p.err = e.message; p.candles = []; p.idx = new Map(); p.eng = eng;
        paneMsg(p, `Data ${p.sym} ${p.tf} belum tersedia (${e.message}).`); paneHeader(p); markDirty(p); return;
      }
    }
    p.eng = eng;
    p.candles = cand.slice(-CFG.MAX_BARS);
    reindex(p);
    p.loading = false;
    if (!keepView) resetView(p);
    paneMsg(p, "");
    paneHeader(p);
    subscribePane(p);
    markDirty(p);
    if (p === AP()) renderPanels();
  }
  function reindex(p) { p.idx = new Map(p.candles.map((k, i) => [k.t, i])); p.haKey = ""; }

  function subscribePane(p) {
    if (!isCrypto(p.sym)) return;
    const s = p.sym.toLowerCase();
    if (p.src === "fut") {
      p.unsub.push(WS.fut.on(`${s}@kline_${TF_INT[p.tf]}`, (d) => onKline(p, d.k)));
    } else {
      // engine (spot) chart: update candle aktif lewat kline spot sesuai TF
      p.unsub.push(WS.spot.on(`${s}@kline_${TF_INT[p.tf]}`, (d) => onKline(p, d.k)));
    }
  }
  function onKline(p, k) {
    if (!k || !p.candles.length) return;
    const t = Math.floor(k.t / 1000), c = p.candles, last = c[c.length - 1];
    const bar = { t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, bv: +k.V, tc: +k.n, forming: !k.x };
    if (t < last.t) return;
    if (t === last.t) c[c.length - 1] = bar;
    else { last.forming = false; c.push(bar); p.idx.set(t, c.length - 1); if (c.length > CFG.MAX_BARS + 500) { c.splice(0, 500); reindex(p); } }
    p.haKey = "";
    markDirty(p);
  }
  async function loadOlder(p) {
    if (p.older || p.noOlder || p.src !== "fut" || !p.candles.length || p.candles.length >= CFG.MAX_BARS) return;
    p.older = true;
    const gen = p.gen;
    try {
      const rows = await loadFutures(p.sym, p.tf, p.candles[0].t * 1000 - 1);
      if (gen !== p.gen) return;
      const fresh = rows.filter((k) => k.t < p.candles[0].t);
      if (!fresh.length) p.noOlder = true;
      else { p.candles = fresh.concat(p.candles); reindex(p); if (p.replay) p.replay.i += fresh.length; markDirty(p); }
    } catch (e) { p.noOlder = true; }
    p.older = false;
  }

  function paneHeader(p) {
    if (!p.el) return;
    const pr = pairOf(p.sym);
    const srcLab = p.src === "fut" ? "Binance Futures" : pr && pr.market === "crypto" ? "Engine · Spot" : `Engine · ${(G.st && G.st.sources && G.st.sources.twelvedata && (G.st.sources.twelvedata.symbols || []).includes(p.sym)) ? "Twelve Data" : "RealMarketAPI"}`;
    p.el.querySelector(".pane-h").innerHTML = `<b>${esc(p.sym)}</b><span>${esc(p.tf)}</span><span class="tag ${p.src === "fut" ? "fut" : ""}">${esc(srcLab)}</span><span class="tag">${esc(G.strategy)}</span>` +
      (p.type !== "candle" ? `<span class="tag">${p.type === "ha" ? "Heikin Ashi" : "Line"}</span>` : "") + (p.replay ? `<span class="tag" style="border-color:var(--yel);color:var(--yel)">REPLAY</span>` : "");
  }
  function paneMsg(p, txt) { const m = p.el && p.el.querySelector(".pane-msg"); if (!m) return; m.hidden = !txt; m.textContent = txt || ""; }

  // ============================================================ OVERLAY (dibaca dari engine)
  function snapOf(sym, tf) { const pr = pairOf(sym); return pr && pr.tf && pr.tf[tf] ? pr.tf[tf].smc : null; }
  /** Peta index jendela canonical -> waktu candle, divalidasi dengan t zona agar tidak salah petakan. */
  function canonTimeMap(p) {
    const snap = snapOf(p.sym, p.tf), eng = p.eng;
    if (!snap || !eng || !eng.candles) return null;
    const closed = eng.candles.filter((k) => !k.forming).map((k) => k.t);
    const n = snap.closed_count || 0;
    if (!n || n > closed.length) return null;
    const off = closed.length - n;
    return (i) => (i == null || i < 0 || i >= n ? null : closed[off + i]);
  }
  const ACTIVE_ST = { unfilled: 1, fresh: 1, tapped: 1, unmitigated: 1, CE: 1, deep: 1 };
  function zonesFor(p) {
    const eng = p.eng; if (!eng) return [];
    const key = (G.st ? G.st.updated_ts : 0) + ":" + p.tf;
    if (p.zc && p.zc.eng === eng && p.zc.key === key) return p.zc.zones;
    const zones = buildZones(p, eng);
    p.zc = { eng, key, zones };
    return zones;
  }
  function buildZones(p, eng) {
    const tmap = canonTimeMap(p);
    const out = [];
    const add = (z, kind) => {
      if (!z || z.top == null || z.bottom == null || !z.t) return;
      let endT = z.end_t || null, known = !!z.end_t;
      if (!known && tmap && z.index != null && tmap(z.index) === z.t) {
        known = true;
        const ei = z.end_i != null ? z.end_i : kind === "FVG" ? z.mitigated_index : z.invalidated_index;
        endT = ei != null ? tmap(ei) : null;
      }
      const active = !!ACTIVE_ST[z.status] && !z.inverted;
      out.push({ kind, dir: z.dir, top: z.top, bottom: z.bottom, t: z.t, endT, known, active, status: z.status,
        breaker: !!z.is_breaker, mitigation: !!z.is_mitigation, ifvg: !!z.inverted, id: z.id });
    };
    (eng.fvg || []).forEach((z) => add(z, "FVG")); (eng.fvg_mit || []).forEach((z) => add(z, "FVG"));
    (eng.ob || []).forEach((z) => add(z, "OB")); (eng.ob_mit || []).forEach((z) => add(z, "OB"));
    return out;
  }

  function strategyOf(p, name) {
    const all = p.eng && p.eng.strategies;
    return all && all[String(name || G.strategy).toLowerCase()] || null;
  }
  function drawSeries(ctx, p, n, a, b, Yy, arr, color, width, dash) {
    if (!arr || !arr.length) return;
    ctx.strokeStyle = color; ctx.lineWidth = width || 1; ctx.setLineDash(dash || []);
    ctx.beginPath(); let started = false;
    for (let i = a; i <= b && i < arr.length; i++) {
      const value = arr[i]; if (value == null || !isFinite(value)) { started = false; continue; }
      const x = xOf(p, i, n), y = Yy(value);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke(); ctx.setLineDash([]);
  }
  function drawBbma(ctx, p, n, a, b, Yy) {
    const bbma = strategyOf(p, "BBMA"), lines = bbma && bbma.lines;
    if (!lines) return;
    drawSeries(ctx, p, n, a, b, Yy, lines.bb_upper, G.colors.pur, 1.1);
    drawSeries(ctx, p, n, a, b, Yy, lines.bb_mid, G.colors.muted, 1, [4, 3]);
    drawSeries(ctx, p, n, a, b, Yy, lines.bb_lower, G.colors.pur, 1.1);
    drawSeries(ctx, p, n, a, b, Yy, lines.ema50, G.colors.yel, 1.5);
    drawSeries(ctx, p, n, a, b, Yy, lines.ma5_high, G.colors.up, 1);
    drawSeries(ctx, p, n, a, b, Yy, lines.ma10_high, hexA(G.colors.up, .55), 1);
    drawSeries(ctx, p, n, a, b, Yy, lines.ma5_low, G.colors.dn, 1);
    drawSeries(ctx, p, n, a, b, Yy, lines.ma10_low, hexA(G.colors.dn, .55), 1);
  }
  function drawStrategySignals(ctx, p, n, a, b, Yy, pw, replayT) {
    if (!G.layers.signals || G.strategy === "SMC") return;
    const payload = strategyOf(p), signals = payload && payload.signals || [];
    const visible = signals.filter((s) => (!replayT || s.t <= replayT) && p.idx.has(s.t));
    visible.forEach((s) => {
      const i = p.idx.get(s.t); if (i < a || i > b) return;
      const buy = s.signal === "BUY", x = xOf(p, i, n), y = Yy(s.entry);
      ctx.fillStyle = buy ? G.colors.up : G.colors.dn;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 6, y + (buy ? 10 : -10)); ctx.lineTo(x + 6, y + (buy ? 10 : -10)); ctx.closePath(); ctx.fill();
      txt(ctx, s.signal, x, y + (buy ? 17 : -17), ctx.fillStyle, { align: "center", size: 9.5, bold: true });
    });
    const latest = visible.length ? visible[visible.length - 1] : null;
    if (!latest) return;
    [[latest.entry, "ENTRY", G.colors.acc], [latest.sl, "SL", G.colors.dn], [latest.tp2, "TP", G.colors.up]].forEach(([price, label, color]) => {
      const y = Math.round(Yy(price)) + .5; if (y < 0 || y > p.Y.mainB) return;
      ctx.strokeStyle = hexA(color, .8); ctx.lineWidth = 1; ctx.setLineDash(label === "ENTRY" ? [] : [5, 4]);
      ctx.beginPath(); ctx.moveTo(Math.max(0, xOf(p, p.idx.get(latest.t), n)), y); ctx.lineTo(pw, y); ctx.stroke(); ctx.setLineDash([]);
      txt(ctx, `${label} ${fx(price, digitsOf(p.sym, price))}`, pw - 4, y - 7, color, { align: "right", size: 9.5, bold: true });
    });
  }

  // ============================================================ CHART DRAW
  let rafOn = false;
  function markDirty(p) { p.dirty = true; if (!rafOn) { rafOn = true; requestAnimationFrame(frame); } }
  function frame() { rafOn = false; G.panes.forEach((p) => { if (p.dirty) { p.dirty = false; draw(p); } }); }
  function resizePane(p) {
    if (!p.cv) return;
    const dpr = window.devicePixelRatio || 1, r = p.el.getBoundingClientRect();
    p.W = Math.max(0, r.width); p.H = Math.max(0, r.height); p.dpr = dpr;
    p.cv.width = Math.round(p.W * dpr); p.cv.height = Math.round(p.H * dpr);
    markDirty(p);
  }
  const visN = (p) => (p.replay && p.replay.i != null ? Math.min(p.candles.length, p.replay.i + 1) : p.candles.length);
  const plotW = (p) => p.W - AXW;
  const xOf = (p, i, n) => plotW(p) - (n - 1 - i + p.view.off) * p.view.sp - p.view.sp / 2;
  const iOfX = (p, x, n) => Math.round(n - 1 + p.view.off - (plotW(p) - x - p.view.sp / 2) / p.view.sp);
  function idxAtTime(p, t, n) {
    const c = p.candles; if (!n) return -1;
    const hit = p.idx.get(t); if (hit != null && hit < n) return hit;
    if (t < c[0].t) return -1;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (c[m].t < t) lo = m + 1; else hi = m; }
    return c[lo].t >= t ? lo : n - 1;
  }
  function heikin(p) {
    const c = p.candles, key = c.length + ":" + (c.length ? c[c.length - 1].c + ":" + c[0].t : "");
    if (p.haKey === key && p.ha) return p.ha;
    const out = new Array(c.length);
    for (let i = 0; i < c.length; i++) {
      const k = c[i], hc = (k.o + k.h + k.l + k.c) / 4, ho = i ? (out[i - 1].o + out[i - 1].c) / 2 : (k.o + k.c) / 2;
      out[i] = { t: k.t, o: ho, c: hc, h: Math.max(k.h, ho, hc), l: Math.min(k.l, ho, hc), v: k.v, forming: k.forming };
    }
    p.ha = out; p.haKey = key; return out;
  }
  function sma(c, n, i) { if (i + 1 < n) return null; let s = 0; for (let j = i - n + 1; j <= i; j++) s += c[j].c; return s / n; }
  function niceStep(range, target) { const raw = range / target, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag; }

  function draw(p) {
    const ctx = p.ctx, W = p.W, H = p.H, C = G.colors;
    if (!ctx || !W || !H) return;
    ctx.setTransform(p.dpr, 0, 0, p.dpr, 0, 0);
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
    const n = visN(p);
    if (!n) { legend(p, null); return; }
    const src = p.type === "ha" ? heikin(p) : p.candles;
    const pw = plotW(p), total = H - TIMEH, L = G.layers;
    const hasVol = L.vol && p.candles[n - 1].v != null;
    const volH = hasVol ? Math.round(total * 0.15) : 0, mainB = total - volH;
    const v = p.view;
    v.off = Math.max(-(n - 6), Math.min(v.off, pw / v.sp - 6));
    const a = Math.max(0, Math.floor(n - 1 + v.off - pw / v.sp) - 1), b = Math.min(n - 1, Math.ceil(n - 1 + v.off));
    if (a <= 3 && p.src === "fut" && !p.replay) loadOlder(p);
    let lo = Infinity, hi = -Infinity;
    for (let i = a; i <= b; i++) { lo = Math.min(lo, src[i].l); hi = Math.max(hi, src[i].h); }
    if (!isFinite(lo)) { lo = src[n - 1].l; hi = src[n - 1].h; }
    if (hi - lo < 1e-12) { hi += Math.abs(hi) * 1e-4 + 1e-9; lo -= Math.abs(lo) * 1e-4 + 1e-9; }
    let top = hi + (hi - lo) * 0.07, bot = lo - (hi - lo) * 0.07;
    if (v.ym) { top = v.ym.mid + v.ym.half; bot = v.ym.mid - v.ym.half; }
    const Yy = (pr) => 6 + (top - pr) / (top - bot) * (mainB - 12), Yp = (y) => top - (y - 6) / (mainB - 12) * (top - bot);
    p.Y = { y: Yy, p: Yp, top, bot, mainB, total, volH };
    const d = digitsOf(p.sym, src[n - 1].c);
    const lastT = p.candles[n - 1].t + TF_SEC[p.tf];
    const xT = (t) => xOf(p, idxAtTime(p, t, n), n);

    // grid + axis harga
    ctx.font = "11px -apple-system,Segoe UI,Roboto,sans-serif"; ctx.textBaseline = "middle";
    const step = niceStep(top - bot, Math.max(3, mainB / 55));
    for (let pr = Math.ceil(bot / step) * step; pr <= top; pr += step) {
      const y = Math.round(Yy(pr)) + 0.5;
      ctx.strokeStyle = C.grid; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(pw, y); ctx.stroke();
      ctx.fillStyle = C.axis; ctx.fillText(fx(pr, d), pw + 5, y);
    }
    const every = Math.max(1, Math.round(95 / v.sp));
    ctx.textAlign = "center";
    for (let i = a; i <= b; i++) {
      if (i % every) continue;
      const x = Math.round(xOf(p, i, n)) + 0.5; if (x < 0 || x > pw) continue;
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, total); ctx.stroke();
      const t = p.candles[i].t, big = p.tf === "D" || p.tf === "W" || p.tf === "H4";
      ctx.fillStyle = C.axis; ctx.fillText(big || wib(t) === "00:00" ? wib(t, "d") + (big && p.tf === "H4" ? " " + wib(t) : "") : wib(t), x, total + 11);
    }
    ctx.textAlign = "left";

    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, pw, mainB); ctx.clip();
    const replayT = p.replay ? p.candles[n - 1].t : null;
    const snap = snapOf(p.sym, p.tf);

    // ---- Range box (engine canonical) ----
    if (G.strategy === "SMC" && L.range && snap && snap.range_box && !p.replay) {
      const rb = snap.range_box, sw = snap.swings || [];
      const t0 = sw.length ? sw[Math.max(0, sw.length - 12)].t : p.candles[a].t;
      const x0 = Math.max(0, xT(t0)), y0 = Yy(rb.high), y1 = Yy(rb.low);
      ctx.fillStyle = hexA(C.pur, 0.06); ctx.fillRect(x0, y0, pw - x0, y1 - y0);
      ctx.setLineDash([6, 4]); ctx.strokeStyle = hexA(C.pur, 0.7); ctx.lineWidth = 1;
      [[rb.high, "Range H"], [rb.eq, "EQ 50%"], [rb.low, "Range L"]].forEach(([pr, lab]) => {
        const y = Math.round(Yy(pr)) + 0.5; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(pw, y); ctx.stroke();
        txt(ctx, lab, pw - 4, y - 7, hexA(C.pur, 0.95), { align: "right", size: 9.5 });
      });
      ctx.setLineDash([]);
    }

    // ---- FVG / OB ----
    if (G.strategy === "SMC" && (L.fvg || L.ob || L.hist)) {
      const zs = zonesFor(p);
      let histCount = 0;
      let allow = null;                         // tampilan ringkas: N zona aktif terdekat per jenis+arah
      if (L.near) {
        allow = new Set(); const px = src[n - 1].c, groups = {};
        zs.forEach((z) => {
          if (replayT != null && z.t > replayT) return;
          const alive = replayT != null && z.known ? !z.endT || z.endT > replayT : z.active;
          if (!alive) return;
          (groups[z.kind + z.dir] = groups[z.kind + z.dir] || []).push(z);
        });
        Object.values(groups).forEach((g) => g.sort((x, y) => Math.min(Math.abs(px - x.top), Math.abs(px - x.bottom)) - Math.min(Math.abs(px - y.top), Math.abs(px - y.bottom))).slice(0, 3).forEach((z) => allow.add(z)));
      }
      for (let k = zs.length - 1; k >= 0; k--) {
        const z = zs[k];
        if (replayT != null && z.t > replayT) continue;
        let alive = z.active, endT = z.endT;
        if (replayT != null && z.known) { alive = !endT || endT > replayT; if (alive) endT = null; }
        if (alive && !(z.kind === "FVG" ? L.fvg : L.ob)) continue;
        if (alive && allow && !allow.has(z)) continue;
        if (!alive) { if (!L.hist || histCount > 40) continue; histCount++; }
        const x0 = xT(z.t) - v.sp / 2;
        let x1 = alive ? pw : endT ? xT(endT) + v.sp / 2 : x0 + 12 * v.sp;
        if (x1 < 0 || x0 > pw) continue;
        const y0 = Yy(z.top), y1 = Yy(z.bottom);
        if (y1 < 0 || y0 > mainB) continue;
        const bull = z.dir === "bull";
        const base = z.kind === "FVG" ? (bull ? C.acc : C.org) : (bull ? C.up : C.dn);
        ctx.globalAlpha = alive ? 1 : 0.45;
        ctx.fillStyle = hexA(base, z.kind === "FVG" ? 0.13 : 0.16); ctx.fillRect(x0, y0, x1 - x0, Math.max(1, y1 - y0));
        ctx.strokeStyle = hexA(base, 0.75); ctx.lineWidth = 1; ctx.setLineDash(alive ? [] : [3, 3]);
        ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, x1 - x0, Math.max(1, y1 - y0)); ctx.setLineDash([]);
        if (y1 - y0 >= 9 && x1 - x0 > 40) {
          const lab = (bull ? "Bull " : "Bear ") + (z.kind === "OB" ? (z.breaker ? "Breaker" : z.mitigation ? "Mitigation" : "OB") : z.ifvg ? "IFVG" : "FVG") + (alive ? "" : " · " + (z.status || ""));
          txt(ctx, lab, Math.min(x1, pw) - 4, (y0 + y1) / 2, C.fg, { align: "right", size: 9.5 });
        }
        ctx.globalAlpha = 1;
      }
    }
    // ---- EQH / EQL ----
    if (G.strategy === "SMC" && L.eq && snap && !p.replay) {
      (snap.equal_highs || []).concat((snap.equal_lows || []).map((x) => Object.assign({ low: true }, x))).forEach((e) => {
        const y = Math.round(Yy(e.price)) + 0.5; if (y < 0 || y > mainB) return;
        ctx.setLineDash([2, 3]); ctx.strokeStyle = C.muted; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(pw, y); ctx.stroke(); ctx.setLineDash([]);
        txt(ctx, (e.low ? "EQL" : "EQH") + " ×" + e.count, 6, y - 7, C.muted, { size: 9.5 });
      });
    }
    // ---- MA / VWAP (tampilan) ----
    if (L.ma) [[20, "#ff9800"], [50, "#2962ff"], [200, "#9c27b0"]].forEach(([len, col]) => {
      ctx.strokeStyle = col; ctx.lineWidth = 1.3; ctx.beginPath(); let st = false;
      for (let i = Math.max(a, len - 1); i <= b; i++) { const m = sma(p.candles, len, i); if (m == null) continue; const x = xOf(p, i, n), y = Yy(m); if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y); }
      ctx.stroke();
    });
    if (L.vwap && hasVol && TF_SEC[p.tf] < 86400) {
      let day = -1, pv = 0, vv = 0; ctx.strokeStyle = C.yel; ctx.lineWidth = 1.3; ctx.beginPath(); let st = false;
      const startI = Math.max(0, a - Math.ceil(86400 / TF_SEC[p.tf]));
      for (let i = startI; i <= b; i++) {
        const k = p.candles[i], dd = Math.floor(k.t / 86400);
        if (dd !== day) { day = dd; pv = 0; vv = 0; st = false; }
        pv += ((k.h + k.l + k.c) / 3) * (k.v || 0); vv += k.v || 0;
        if (i < a || !vv) continue;
        const x = xOf(p, i, n), y = Yy(pv / vv);
        if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    if (G.strategy === "BBMA") drawBbma(ctx, p, n, a, b, Yy);

    // ---- candles ----
    const bw = Math.max(1, Math.min(v.sp * 0.72, v.sp - 1));
    if (p.type === "line") {
      ctx.strokeStyle = C.acc; ctx.lineWidth = 1.6; ctx.beginPath();
      for (let i = a; i <= b; i++) { const x = xOf(p, i, n), y = Yy(src[i].c); if (i === a) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
      ctx.stroke();
    } else {
      for (let i = a; i <= b; i++) {
        const k = src[i], x = Math.round(xOf(p, i, n)) + 0.5, up = k.c >= k.o, col = up ? C.up : C.dn;
        ctx.globalAlpha = k.forming ? 0.6 : 1; ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, Yy(k.h)); ctx.lineTo(x, Yy(k.l)); ctx.stroke();
        const yo = Yy(k.o), yc = Yy(k.c);
        ctx.fillRect(Math.round(x - bw / 2), Math.min(yo, yc), Math.max(1, Math.round(bw)), Math.max(1, Math.abs(yc - yo)));
      }
      ctx.globalAlpha = 1;
    }
    drawStrategySignals(ctx, p, n, a, b, Yy, pw, replayT);
    // ---- swings ----
    if (G.strategy === "SMC" && L.swings && snap && !p.replay) {
      (snap.swings || []).slice(-30).forEach((s) => {
        const i = idxAtTime(p, s.t, n); if (i < a || i > b || p.candles[i].t !== s.t) return;
        const x = xOf(p, i, n), hi = s.type === "HIGH", y = Yy(s.price) + (hi ? -6 : 6);
        const swept = /sweep/.test(s.status || ""), broken = /broken|pending/.test(s.status || "");
        ctx.fillStyle = swept ? C.yel : broken ? C.muted : hi ? C.dn : C.up;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 4, y + (hi ? -7 : 7)); ctx.lineTo(x + 4, y + (hi ? -7 : 7)); ctx.closePath(); ctx.fill();
        if (v.sp >= 5 && (swept || broken)) txt(ctx, swept ? "sweep" + (s.sweep_age != null ? "(" + s.sweep_age + "c)" : "") : s.status, x, y + (hi ? -15 : 15), ctx.fillStyle, { align: "center", size: 9 });
      });
    }
    // ---- MSS / CISD ----
    if (G.strategy === "SMC" && L.events && p.eng && !p.replay) {
      (p.eng.events || []).forEach((e) => {
        const x1 = xT(e.t), x0 = Math.max(0, x1 - 30 * v.sp); if (x1 < 0) return;
        const y = Math.round(Yy(e.level)) + 0.5, col = e.dir === "bull" ? C.up : C.dn;
        ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.setLineDash(e.label === "CISD" ? [5, 3] : []);
        ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke(); ctx.setLineDash([]);
        txt(ctx, e.label + (e.dir === "bull" ? " ▲" : " ▼"), x1 - 4, e.dir === "bull" ? y - 8 : y + 8, col, { align: "right", size: 10, bold: true });
      });
    }
    // ---- alert lines ----
    if (L.alerts) G.alerts.filter((al) => al.sym === p.sym && !al.done).forEach((al) => {
      const y = Math.round(Yy(al.price)) + 0.5; if (y < 0 || y > mainB) return;
      ctx.setLineDash([8, 4]); ctx.strokeStyle = C.yel; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(pw, y); ctx.stroke(); ctx.setLineDash([]);
      txt(ctx, "🔔 " + fx(al.price, d), 6, y - 8, C.yel, { size: 10 });
    });
    // last price line
    const last = src[n - 1];
    ctx.setLineDash([1, 3]); ctx.strokeStyle = last.c >= last.o ? C.up : C.dn;
    ctx.beginPath(); ctx.moveTo(0, Math.round(Yy(last.c)) + 0.5); ctx.lineTo(pw, Math.round(Yy(last.c)) + 0.5); ctx.stroke(); ctx.setLineDash([]);
    ctx.restore();

    // price tag + countdown
    {
      const ly = Yy(p.candles[n - 1].c), rem = p.replay ? 0 : lastT - Math.floor(Date.now() / 1000);
      const cd = rem > 0 ? (rem >= 3600 ? Math.floor(rem / 3600) + ":" : "") + String(Math.floor(rem % 3600 / 60)).padStart(2, "0") + ":" + String(rem % 60).padStart(2, "0") : "";
      ctx.fillStyle = p.candles[n - 1].c >= p.candles[n - 1].o ? C.up : C.dn;
      ctx.fillRect(pw, ly - 10, AXW, cd ? 33 : 20);
      txt(ctx, fx(p.candles[n - 1].c, d), pw + 4, ly, "#fff", { bold: true });
      if (cd) txt(ctx, cd, pw + 4, ly + 14, "rgba(255,255,255,.85)", { size: 10 });
    }
    // ---- volume ----
    if (hasVol) {
      const vt = mainB, vb = total;
      ctx.strokeStyle = C.line; ctx.beginPath(); ctx.moveTo(0, vt + 0.5); ctx.lineTo(W, vt + 0.5); ctx.stroke();
      let vmax = 0; for (let i = a; i <= b; i++) vmax = Math.max(vmax, p.candles[i].v || 0);
      for (let i = a; i <= b; i++) {
        const k = p.candles[i], h = vmax ? (k.v || 0) / vmax * (vb - vt - 6) : 0, x = xOf(p, i, n);
        ctx.fillStyle = hexA(k.c >= k.o ? C.up : C.dn, k.forming ? 0.25 : 0.45);
        ctx.fillRect(Math.round(x - bw / 2), vb - h, Math.max(1, Math.round(bw)), h);
      }
      txt(ctx, "Vol " + fq(vmax), pw + 4, vt + 10, C.axis, { size: 10 });
    }
    // ---- crosshair ----
    const hv = p.hover;
    if (hv && hv.x < pw && hv.y < total) {
      const i = Math.max(0, Math.min(n - 1, iOfX(p, hv.x, n))), x = Math.round(xOf(p, i, n)) + 0.5;
      ctx.setLineDash([4, 4]); ctx.strokeStyle = C.muted; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, total); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, Math.round(hv.y) + 0.5); ctx.lineTo(pw, Math.round(hv.y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
      if (hv.y < mainB) { ctx.fillStyle = C.fg; ctx.fillRect(pw, hv.y - 9, AXW, 18); txt(ctx, fx(Yp(hv.y), d), pw + 4, hv.y, C.bg, {}); }
      const tl = wib(p.candles[i].t, "full"); ctx.font = "11px sans-serif"; const tw = ctx.measureText(tl).width + 10;
      ctx.fillStyle = C.fg; ctx.fillRect(x - tw / 2, total + 1, tw, TIMEH - 2); txt(ctx, tl, x, total + 11, C.bg, { align: "center" });
      legend(p, i, src, d);
    } else legend(p, n - 1, src, d);
    if (p.replay) { $("rp-time").textContent = wib(p.candles[n - 1].t, "full") + " WIB · " + (n) + "/" + p.candles.length; }
  }
  function txt(ctx, s, x, y, col, o) {
    ctx.font = (o.bold ? "bold " : "") + (o.size || 11) + "px -apple-system,Segoe UI,Roboto,sans-serif";
    ctx.textAlign = o.align || "left"; ctx.textBaseline = "middle"; ctx.fillStyle = col; ctx.fillText(s, x, y); ctx.textAlign = "left";
  }
  function hexA(col, a) {
    col = (col || "#888").trim();
    if (col.startsWith("#")) {
      let h = col.slice(1); if (h.length === 3) h = h.split("").map((c) => c + c).join("");
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      return `rgba(${r},${g},${b},${a})`;
    }
    return col;
  }
  let legKey = new WeakMap();
  function legend(p, i, src, d) {
    const el = p.el && p.el.querySelector(".pane-leg"); if (!el) return;
    if (i == null) { el.innerHTML = ""; return; }
    const k = src[i], raw = p.candles[i];
    const key = p.sym + p.tf + i + k.c + k.h + k.l + (raw.v || 0) + p.type;
    if (legKey.get(p) === key) return; legKey.set(p, key);
    const ch = k.c - k.o, pct = k.o ? ch / k.o * 100 : 0, cls = ch >= 0 ? "up" : "dn";
    const vol = raw.v != null ? `<span class="muted">V ${fq(raw.v)}${raw.bv != null && raw.v ? " · Buy " + Math.round(100 * raw.bv / raw.v) + "% · Δ " + fq(2 * raw.bv - raw.v) : ""}</span>` : "";
    el.innerHTML = `<span class="muted">${wib(raw.t, "full")}${raw.forming ? " (berjalan)" : ""}</span><span class="${cls}">O ${fx(k.o, d)}</span><span class="${cls}">H ${fx(k.h, d)}</span><span class="${cls}">L ${fx(k.l, d)}</span><span class="${cls}">C ${fx(k.c, d)}</span><span class="${cls}">${ch >= 0 ? "+" : ""}${fx(pct, 2)}%</span>${vol}`;
  }

  // ============================================================ INTERACTION
  const SP_MIN = 1.2, SP_MAX = 60;
  function resetView(p) { p.view.sp = p.W < 600 ? 6 : 8; p.view.off = 6; p.view.ym = null; p.hover = null; p.cross = false; markDirty(p); }
  function zoomAt(p, f, x) {
    const n = visN(p), pw = plotW(p); if (!n) return;
    if (x == null || x > pw) x = Math.min(pw, xOf(p, n - 1, n));
    const fi = n - 1 + p.view.off - (pw - x - p.view.sp / 2) / p.view.sp;
    p.view.sp = Math.max(SP_MIN, Math.min(SP_MAX, p.view.sp * f));
    p.view.off = fi - (n - 1) + (pw - x - p.view.sp / 2) / p.view.sp;
    markDirty(p);
  }
  function bindPointer(p) {
    const cv = p.cv, ptrs = new Map();
    let drag = null, pinch = null, inertia = 0, tapT = 0;
    const rel = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const stopIn = () => { if (inertia) cancelAnimationFrame(inertia); inertia = 0; };
    cv.addEventListener("pointerdown", (e) => {
      if (!p.candles.length) return;
      stopIn(); cv.setPointerCapture(e.pointerId);
      const q = rel(e); ptrs.set(e.pointerId, q);
      if (ptrs.size === 1) {
        const axis = q.x > plotW(p) ? "y" : "pan";
        if (axis === "y" && !p.view.ym && p.Y) p.view.ym = { mid: (p.Y.top + p.Y.bot) / 2, half: (p.Y.top - p.Y.bot) / 2 };
        drag = { x0: q.x, y0: q.y, off: p.view.off, ym: p.view.ym ? Object.assign({}, p.view.ym) : null, moved: false, touch: e.pointerType !== "mouse", t0: performance.now(), hist: [[performance.now(), q.x]], axis };
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: (a.x + b.x) / 2, sp: p.view.sp, off: p.view.off }; drag = null; p.hover = null;
      }
    });
    cv.addEventListener("pointermove", (e) => {
      if (!p.candles.length) return;
      const q = rel(e);
      if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, q);
      if (pinch && ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()], dd = Math.hypot(a.x - b.x, a.y - b.y) || 1, mid = (a.x + b.x) / 2;
        p.view.sp = pinch.sp; p.view.off = pinch.off; zoomAt(p, dd / pinch.d, pinch.mid); p.view.off -= (mid - pinch.mid) / p.view.sp; return;
      }
      if (drag) {
        const dx = q.x - drag.x0, dy = q.y - drag.y0;
        if (!drag.moved && Math.hypot(dx, dy) > (drag.touch ? 6 : 2)) drag.moved = true;
        if (drag.moved) {
          if (drag.axis === "y") { if (p.view.ym) p.view.ym.half = Math.max(1e-9, drag.ym.half * Math.exp(dy * 0.006)); }
          else {
            p.view.off = drag.off - dx / p.view.sp;
            if (p.view.ym && drag.ym && p.Y) p.view.ym.mid = drag.ym.mid + dy * (2 * drag.ym.half) / (p.Y.mainB - 12);
            drag.hist.push([performance.now(), q.x]); if (drag.hist.length > 6) drag.hist.shift();
            if (drag.touch && !p.cross) p.hover = null;
          }
        }
        if (!drag.touch) p.hover = q;
        markDirty(p); return;
      }
      if (e.pointerType === "mouse") { p.hover = q; markDirty(p); }
    });
    const end = (e) => {
      ptrs.delete(e.pointerId);
      if (pinch) { if (ptrs.size < 2) pinch = null; drag = null; return; }
      if (!drag) return;
      const dr = drag; drag = null;
      if (e.type === "pointercancel") return;
      const q = rel(e);
      if (!dr.moved && performance.now() - dr.t0 < 350) {               // TAP / CLICK
        if (G.replayPick && p === AP() && q.x < plotW(p)) { startReplayAt(p, iOfX(p, q.x, visN(p))); return; }
        if (dr.axis === "y") { const now = performance.now(); if (now - tapT < 350) { p.view.ym = null; markDirty(p); } tapT = now; return; }
        if (dr.touch) {
          const now = performance.now();
          if (now - tapT < 320) { resetView(p); tapT = 0; return; }
          tapT = now; p.cross = !p.cross; p.hover = p.cross ? q : null; markDirty(p);
        }
        return;
      }
      if (dr.touch && dr.moved && dr.axis === "pan" && dr.hist.length > 1) {
        const [t1, x1] = dr.hist[dr.hist.length - 1], [t0, x0] = dr.hist[0];
        let vel = (x1 - x0) / Math.max(1, t1 - t0); if (performance.now() - t1 > 80) vel = 0;
        let lt = performance.now();
        const stepF = (now) => { const dt = now - lt; lt = now; p.view.off -= vel * dt / p.view.sp; vel *= Math.pow(0.94, dt / 16); draw(p); inertia = Math.abs(vel) > 0.02 ? requestAnimationFrame(stepF) : 0; };
        if (Math.abs(vel) > 0.1) inertia = requestAnimationFrame(stepF);
      }
    };
    cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
    cv.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse" && !drag) { p.hover = null; markDirty(p); } });
    cv.addEventListener("wheel", (e) => {
      if (!p.candles.length) return; e.preventDefault(); stopIn();
      const q = rel(e);
      if (q.x > plotW(p)) { if (!p.view.ym && p.Y) p.view.ym = { mid: (p.Y.top + p.Y.bot) / 2, half: (p.Y.top - p.Y.bot) / 2 }; if (p.view.ym) p.view.ym.half *= e.deltaY > 0 ? 1.1 : 1 / 1.1; markDirty(p); return; }
      if (e.ctrlKey) zoomAt(p, Math.exp(-e.deltaY * 0.01), q.x);
      else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { p.view.off += e.deltaX / p.view.sp; markDirty(p); }
      else zoomAt(p, e.deltaY < 0 ? 1.12 : 1 / 1.12, q.x);
    }, { passive: false });
    cv.addEventListener("dblclick", () => resetView(p));
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  // ============================================================ REPLAY
  function toggleReplay() {
    const p = AP();
    if (p.replay || G.replayPick) { exitReplay(); return; }
    if (!p.candles.length) return;
    G.replayPick = true;
    toast("Replay: ketuk/klik chart pada titik awal yang ingin diputar ulang.");
    onActiveChanged();
  }
  function startReplayAt(p, i) {
    G.replayPick = false;
    i = Math.max(20, Math.min(p.candles.length - 1, i));
    p.replay = { i, playing: false, timer: 0 };
    p.view.off = 6; p.hover = null; p.cross = false;
    paneHeader(p); updateReplayBar(); markDirty(p); onActiveChanged();
  }
  function stopReplayTimer(p) { if (p.replay && p.replay.timer) { clearInterval(p.replay.timer); p.replay.timer = 0; p.replay.playing = false; } }
  function exitReplay() {
    G.replayPick = false;
    const p = AP(); if (p.replay) { stopReplayTimer(p); p.replay = null; paneHeader(p); resetView(p); }
    updateReplayBar(); onActiveChanged();
  }
  function replayStep(dir) {
    const p = AP(); if (!p.replay) return;
    p.replay.i = Math.max(1, Math.min(p.candles.length - 1, p.replay.i + dir));
    if (p.replay.i >= p.candles.length - 1) stopReplayTimer(p);
    updateReplayBar(); markDirty(p);
  }
  function replayPlay() {
    const p = AP(); if (!p.replay) return;
    if (p.replay.playing) { stopReplayTimer(p); updateReplayBar(); return; }
    const spd = +$("rp-speed").value || 2;
    p.replay.playing = true;
    p.replay.timer = setInterval(() => replayStep(1), Math.max(40, 1000 / spd));
    updateReplayBar();
  }
  function updateReplayBar() {
    const p = AP(), on = !!(p && (p.replay || G.replayPick));
    $("replay-bar").hidden = !on;
    $("rp-hint").hidden = !G.replayPick;
    ["rp-back", "rp-play", "rp-fwd"].forEach((id) => ($(id).disabled = !(p && p.replay)));
    $("rp-play").textContent = p && p.replay && p.replay.playing ? "⏸" : "▶";
    if (!(p && p.replay)) $("rp-time").textContent = "";
    $("replay-btn").classList.toggle("on", on);
  }

  // ============================================================ TOP BAR
  function tfsFor(sym) { return isCrypto(sym) ? TFS_CRYPTO : TFS_FX; }
  function renderTfSeg() {
    const p = AP();
    $("tf-seg").innerHTML = tfsFor(p.sym).map((t) => `<button type="button" role="tab" aria-selected="${t === p.tf}" class="${t === p.tf ? "on" : ""}" data-v="${t}">${t}</button>`).join("");
  }
  function renderTypeSeg() { const p = AP(); $("type-seg").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === p.type)); }
  function renderStrategySeg() { $("strategy-seg").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === G.strategy)); }
  function renderSrcSeg() {
    const p = AP(), cr = isCrypto(p.sym);
    $("src-seg").querySelectorAll("button").forEach((b) => { b.classList.toggle("on", b.dataset.v === p.src); b.disabled = !cr && b.dataset.v === "fut"; });
  }
  function renderLayoutSeg() { $("layout-seg").querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.v === G.layout)); }
  function setPaneSym(sym) {
    const p = AP(); if (!pairOf(sym) || p.sym === sym) return;
    p.sym = sym;
    if (!tfsFor(sym).includes(p.tf)) p.tf = "M15";
    savePanes(); loadPane(p); onActiveChanged();
  }
  function setPaneTf(tf) { const p = AP(); if (p.tf === tf) return; p.tf = tf; savePanes(); loadPane(p); onActiveChanged(); }

  function bindTop() {
    $("tf-seg").addEventListener("click", (e) => { const v = e.target.dataset && e.target.dataset.v; if (v) setPaneTf(v); });
    $("strategy-seg").addEventListener("click", (e) => {
      const value = e.target.dataset && e.target.dataset.v;
      if (!value || !["SMC", "BOS", "BBMA"].includes(value)) return;
      G.strategy = value; LS.set("strategy", value); renderStrategySeg();
      G.panes.forEach((p) => { paneHeader(p); markDirty(p); });
      if (G.tab === "strategi") loadExtra(AP().sym, false); renderPanels();
    });
    $("type-seg").addEventListener("click", (e) => { const v = e.target.dataset && e.target.dataset.v; if (!v) return; const p = AP(); p.type = v; LS.set("type", v); savePanes(); paneHeader(p); renderTypeSeg(); markDirty(p); });
    $("src-seg").addEventListener("click", (e) => {
      const v = e.target.dataset && e.target.dataset.v; if (!v || e.target.disabled) return;
      const p = AP(); LS.set("src_" + p.id, v); LS.set("src", v); loadPane(p, false).then(onActiveChanged);
    });
    $("layout-seg").addEventListener("click", (e) => {
      const v = +(e.target.dataset && e.target.dataset.v); if (!v) return;
      const before = G.panes.length; G.layout = v; buildPanes(); renderLayoutSeg();
      G.panes.slice(before).forEach((p) => loadPane(p));
    });
    $("replay-btn").addEventListener("click", toggleReplay);
    $("rp-back").addEventListener("click", () => replayStep(-1));
    $("rp-fwd").addEventListener("click", () => replayStep(1));
    $("rp-play").addEventListener("click", replayPlay);
    $("rp-exit").addEventListener("click", exitReplay);
    $("rp-speed").addEventListener("change", () => { const p = AP(); if (p.replay && p.replay.playing) { stopReplayTimer(p); replayPlay(); } });
    $("theme-btn").addEventListener("click", () => {
      const t = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", t); LS.set("theme", t); readColors(); G.panes.forEach(markDirty);
    });
    // popovers
    const pop = (btn, box, onOpen) => {
      $(btn).addEventListener("click", (e) => {
        e.stopPropagation();
        const el = $(box), open = el.hidden;
        document.querySelectorAll(".pop").forEach((x) => (x.hidden = true));
        if (!open) return;
        const r = $(btn).getBoundingClientRect();
        el.hidden = false;
        el.style.top = Math.round(r.bottom + 6) + "px";
        el.style.left = Math.round(Math.max(6, Math.min(window.innerWidth - el.offsetWidth - 6, r.left))) + "px";
        if (onOpen) onOpen();
      });
    };
    pop("layers-btn", "layers-pop");
    pop("sym-btn", "sym-pop", () => { $("sym-search").value = ""; renderSymList(); $("sym-search").focus(); });
    document.addEventListener("click", (e) => { if (!e.target.closest(".pop")) document.querySelectorAll(".pop").forEach((x) => (x.hidden = true)); });
    $("layers-pop").querySelectorAll("input[data-l]").forEach((el) => {
      el.checked = !!G.layers[el.dataset.l];
      el.addEventListener("change", () => { G.layers[el.dataset.l] = el.checked; LS.set("layers", G.layers); G.panes.forEach(markDirty); });
    });
    $("sym-search").addEventListener("input", renderSymList);
    $("sym-search").addEventListener("keydown", (e) => { if (e.key === "Enter") { const b = $("sym-list").querySelector("button"); if (b) b.click(); } });
    $("sym-list").addEventListener("click", (e) => { const b = e.target.closest("button[data-s]"); if (!b) return; $("sym-pop").hidden = true; setPaneSym(b.dataset.s); });
    // tabs
    $("side-tabs").addEventListener("click", (e) => { const t = e.target.dataset && e.target.dataset.t; if (t) setTab(t); });
    // mobile nav
    $("mnav").addEventListener("click", (e) => {
      const m = e.target.dataset && e.target.dataset.m; if (!m) return;
      document.body.classList.remove("m-watch", "m-side");
      if (m !== "chart") document.body.classList.add("m-" + m);
      $("mnav").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.m === m));
    });
    // keyboard
    document.addEventListener("keydown", (e) => {
      if (/input|textarea|select/i.test(e.target.tagName)) return;
      const p = AP(); if (!p) return;
      if (e.key === "ArrowLeft") { p.view.off += 5; markDirty(p); }
      else if (e.key === "ArrowRight") { p.view.off -= 5; markDirty(p); }
      else if (e.key === "+" || e.key === "=") zoomAt(p, 1.2, null);
      else if (e.key === "-") zoomAt(p, 1 / 1.2, null);
      else if (e.key === "r" || e.key === "R") toggleReplay();
      else if (e.key === " " && p.replay) { e.preventDefault(); replayPlay(); }
      else if (e.key === "." && p.replay) replayStep(1);
      else if (e.key === "," && p.replay) replayStep(-1);
      else if (e.key === "Escape") { if (p.replay || G.replayPick) exitReplay(); document.querySelectorAll(".pop").forEach((x) => (x.hidden = true)); }
    });
    window.addEventListener("resize", () => G.panes.forEach(resizePane));
  }
  function renderSymList() {
    const q = $("sym-search").value.trim().toUpperCase(), cur = AP().sym;
    const syms = Object.keys(G.st ? G.st.pairs : {}).filter((s) => !q || s.includes(q));
    $("sym-list").innerHTML = syms.map((s) => { const pr = pairOf(s); return `<button type="button" data-s="${esc(s)}" class="${s === cur ? "on" : ""}"><b>${esc(s)}</b><span class="muted">${pr.market === "crypto" ? "Crypto · Futures" : "Forex/Metal"}</span></button>`; }).join("") || `<p class="muted">Tidak ditemukan.</p>`;
  }

  // ============================================================ WATCHLIST
  const miniUnsub = new Map();
  function syncMini() {
    const want = new Set(Object.keys(G.st.pairs).filter(isCrypto));
    miniUnsub.forEach((f, s) => { if (!want.has(s)) { f(); miniUnsub.delete(s); } });
    want.forEach((s) => { if (!miniUnsub.has(s)) miniUnsub.set(s, WS.fut.on(s.toLowerCase() + "@miniTicker", (d) => onMini(s, d))); });
  }
  let watchTimer = 0;
  function onMini(sym, d) {
    G.mini[sym] = { c: +d.c, o: +d.o, q: +d.q, ts: Date.now() };
    checkAlerts(sym, +d.c);
    if (!watchTimer) watchTimer = setTimeout(() => { watchTimer = 0; renderWatchPrices(); }, 500);
  }
  function renderWatch() {
    if (!G.st) return;
    const groups = { crypto: [], forex: [] };
    Object.keys(G.st.pairs).forEach((s) => groups[G.st.pairs[s].market === "crypto" ? "crypto" : "forex"].push(s));
    const cur = AP() ? AP().sym : null;
    let h = "";
    [["crypto", "CRYPTO · BINANCE FUTURES"], ["forex", "FOREX / METAL · ENGINE"]].forEach(([g, lab]) => {
      if (!groups[g].length) return;
      h += `<div class="wl-g">${lab}</div>` + groups[g].map((s) => `<button type="button" class="wl ${s === cur ? "on" : ""}" data-s="${esc(s)}"><b>${esc(s)}</b><span class="px" data-px="${esc(s)}">-</span><span class="sm" data-sm="${esc(s)}"></span><span class="ch" data-ch="${esc(s)}"></span></button>`).join("");
    });
    $("watch-list").innerHTML = h;
    renderWatchPrices();
  }
  function renderWatchPrices() {
    if (!G.st) return;
    Object.keys(G.st.pairs).forEach((s) => {
      const pr = G.st.pairs[s], m = G.mini[s], pxEl = document.querySelector(`[data-px="${s}"]`); if (!pxEl) return;
      const px = m ? m.c : pr.price, d = digitsOf(s, px);
      pxEl.textContent = fx(px, d);
      const chEl = document.querySelector(`[data-ch="${s}"]`), smEl = document.querySelector(`[data-sm="${s}"]`);
      let ch = null;
      if (m && m.o) ch = (m.c - m.o) / m.o * 100; else if (pr.ticker) ch = pr.ticker.change_pct;
      chEl.textContent = ch == null ? "" : (ch >= 0 ? "+" : "") + ch.toFixed(2) + "%";
      chEl.className = "ch " + (ch == null ? "" : ch >= 0 ? "up" : "dn");
      const snap = pr.tf && pr.tf.H1 && pr.tf.H1.smc;
      smEl.textContent = snap ? "H1 " + String(snap.structure_class || "-").split("/")[0] : (m ? "Vol " + usd(m.q) : "engine");
    });
  }
  function bindWatch() { $("watch-list").addEventListener("click", (e) => { const b = e.target.closest("button[data-s]"); if (b) { setPaneSym(b.dataset.s); if (window.innerWidth <= 900) $("mnav").querySelector('[data-m="chart"]').click(); } }); }

  // ============================================================ ORDER FLOW (Futures, pair aktif)
  function flowStart(sym) {
    if (G.flow && G.flow.sym === sym) return;
    if (G.flow) { G.flow.unsub.forEach((f) => f()); clearInterval(G.flow.poll); }
    G.flow = null;
    if (!isCrypto(sym)) { renderFlow(); return; }
    const s = sym.toLowerCase();
    const F = G.flow = { sym, unsub: [], book: null, tape: [], buy: 0, sell: 0, since: Date.now(), mark: null, liq: [], oi: null, lsr: null, poll: 0, big: 0, sizes: [] };
    F.unsub.push(WS.fut.on(s + "@aggTrade", (d) => {
      const tr = { p: +d.p, q: +d.q, ms: d.T, side: d.m ? "SELL" : "BUY" }; tr.usd = tr.p * tr.q;
      F.tape.unshift(tr); if (F.tape.length > 80) F.tape.length = 80;
      if (tr.side === "BUY") F.buy += tr.q; else F.sell += tr.q;
      F.sizes.push(tr.usd); if (F.sizes.length > 2000) F.sizes.splice(0, 500);
      checkAlerts(sym, tr.p); flowDirty();
    }));
    F.unsub.push(WS.futPub.on(s + "@depth20@100ms", (d) => { F.book = { bids: (d.b || []).map((x) => [+x[0], +x[1]]), asks: (d.a || []).map((x) => [+x[0], +x[1]]) }; flowDirty(); }));
    F.unsub.push(WS.fut.on(s + "@markPrice@1s", (d) => { F.mark = { p: +d.p, i: +d.i, r: +d.r, T: d.T }; flowDirty(); }));
    F.unsub.push(WS.fut.on(s + "@forceOrder", (d) => { const o = d.o || {}; F.liq.unshift({ side: o.S, p: +o.ap || +o.p, q: +o.z || +o.q, ms: o.T }); if (F.liq.length > 30) F.liq.length = 30; flowDirty(); }));
    const pollOi = async () => {
      try { const j = await getJSON(`${CFG.FAPI}/openInterest?symbol=${sym}`, true); if (G.flow === F) F.oi = { q: +j.openInterest, t: j.time }; } catch (e) { /* abaikan */ }
      try { const j = await getJSON(`${CFG.FDATA}/globalLongShortAccountRatio?symbol=${sym}&period=5m&limit=1`, true); if (G.flow === F && j[0]) F.lsr = { r: +j[0].longShortRatio, l: +j[0].longAccount, s: +j[0].shortAccount }; } catch (e) { /* abaikan */ }
      flowDirty();
    };
    pollOi(); F.poll = setInterval(pollOi, 30000);
    renderFlow();
  }
  let flowTimer = 0;
  function flowDirty() { if (G.tab !== "flow" || flowTimer) return; flowTimer = setTimeout(() => { flowTimer = 0; renderFlow(); }, 350); }
  function renderFlow() {
    const el = $("tab-flow"), p = AP(); if (!p) return;
    if (!isCrypto(p.sym)) { el.innerHTML = `<h3>Order Flow</h3><p class="muted">Order flow live hanya tersedia untuk pair crypto Binance Futures. ${esc(p.sym)} memakai data engine.</p>`; return; }
    const F = G.flow; if (!F) { el.innerHTML = `<h3>Order Flow</h3><p class="muted">Menghubungkan…</p>`; return; }
    const pr = pairOf(p.sym), px = (F.mark && F.mark.p) || (G.mini[p.sym] && G.mini[p.sym].c) || pr.price, d = digitsOf(p.sym, px);
    let h = `<h3>Order Flow · ${esc(F.sym)} · Binance Futures</h3>`;
    if (F.mark) {
      const fr = F.mark.r * 100, left = F.mark.T ? Math.max(0, Math.round((F.mark.T - Date.now()) / 60000)) : null;
      h += `<div class="kv"><div><small>Mark price</small><b>${fx(F.mark.p, d)}</b></div><div><small>Index price</small><b>${fx(F.mark.i, d)}</b></div>
        <div><small>Funding rate</small><b class="${fr >= 0 ? "up" : "dn"}">${fr >= 0 ? "+" : ""}${fr.toFixed(4)}%</b></div><div><small>Funding berikutnya</small><b>${left != null ? Math.floor(left / 60) + "j " + (left % 60) + "m" : "-"}</b></div></div>`;
    }
    if (F.oi || F.lsr) h += `<div class="kv"><div><small>Open interest</small><b>${F.oi ? fq(F.oi.q) + " · " + usd(F.oi.q * px) : "-"}</b></div><div><small>Long/Short akun (5m)</small><b>${F.lsr ? F.lsr.r.toFixed(2) + " (" + (F.lsr.l * 100).toFixed(0) + "% L)" : "-"}</b></div></div>`;
    const tot = F.buy + F.sell, mins = Math.round((Date.now() - F.since) / 60000);
    if (tot > 0) h += `<div class="row"><span>Agresif beli/jual sejak dibuka (${mins} mnt)</span><span><b class="up">${fq(F.buy)}</b> / <b class="dn">${fq(F.sell)}</b></span></div>
      <div class="bar2"><b style="width:${(100 * F.buy / tot).toFixed(1)}%"></b><s></s></div><div class="row"><span>CVD sesi</span><span class="${F.buy - F.sell >= 0 ? "up" : "dn"}">${F.buy - F.sell >= 0 ? "+" : ""}${fq(F.buy - F.sell)}</span></div>`;
    // order book
    if (F.book && F.book.bids.length && F.book.asks.length) {
      const rows = 10, asks = F.book.asks.slice(0, rows), bids = F.book.bids.slice(0, rows);
      const mx = Math.max(...asks.map((x) => x[1]), ...bids.map((x) => x[1]));
      const row = (x, side) => `<div class="lvl ${side}"><i style="width:${(100 * x[1] / mx).toFixed(1)}%"></i><span class="${side === "a" ? "dn" : "up"}">${fx(x[0], d)}</span><span>${fq(x[1])}</span><span class="muted">${usd(x[0] * x[1])}</span></div>`;
      const sb = bids.reduce((s, x) => s + x[0] * x[1], 0), sa = asks.reduce((s, x) => s + x[0] * x[1], 0);
      h += `<h4>Order book (20 level, live 100ms)</h4><div class="book">${asks.slice().reverse().map((x) => row(x, "a")).join("")}
        <div class="mid"><span>${fx((bids[0][0] + asks[0][0]) / 2, d)}</span><span class="muted">spread ${fx(asks[0][0] - bids[0][0], d)}</span><span class="${sb >= sa ? "up" : "dn"}">bid ${(100 * sb / (sb + sa)).toFixed(0)}%</span></div>${bids.map((x) => row(x, "b")).join("")}</div>`;
    } else h += `<p class="muted">Order book menunggu stream…</p>`;
    // tape
    const sorted = F.sizes.slice().sort((a, b) => a - b), thr = sorted.length > 50 ? sorted[Math.floor(sorted.length * 0.98)] : Infinity;
    h += `<h4>Transaksi (Time & Sales)</h4><div class="tape">` + (F.tape.length ? F.tape.slice(0, 30).map((x) => `<div class="tr ${x.usd >= thr ? "big" : ""}"><span class="${x.side === "BUY" ? "up" : "dn"}">${fx(x.p, d)}</span><span>${fq(x.q)}</span><span class="muted">${wib(Math.floor(x.ms / 1000), "s")}</span></div>`).join("") : `<p class="muted">Menunggu transaksi…</p>`) + `</div>`;
    if (isFinite(thr)) h += `<p class="muted">Sorotan kuning = transaksi ≥ ${usd(thr)} (2% terbesar sesi ini).</p>`;
    h += `<h4>Likuidasi</h4>` + (F.liq.length ? `<div class="tape">${F.liq.slice(0, 12).map((x) => `<div class="tr"><span class="${x.side === "SELL" ? "dn" : "up"}">${x.side === "SELL" ? "Long liq" : "Short liq"}</span><span>${fx(x.p, d)}</span><span class="muted">${usd(x.p * x.q)}</span></div>`).join("")}</div>` : `<p class="muted">Belum ada likuidasi sejak panel dibuka.</p>`);
    el.innerHTML = h;
  }

  // ============================================================ ALERTS
  const lastPx = {};
  function checkAlerts(sym, px) {
    const prev = lastPx[sym]; lastPx[sym] = px;
    if (prev == null) return;
    let changed = false;
    G.alerts.forEach((al) => {
      if (al.done || al.sym !== sym) return;
      const hit = (prev < al.price && px >= al.price) || (prev > al.price && px <= al.price);
      if (!hit) return;
      al.done = Date.now(); al.hitPx = px; changed = true;
      const msg = `🔔 ${sym} menyentuh ${fx(al.price, digitsOf(sym, px))}${al.note ? " – " + al.note : ""}`;
      toast(msg, "alert"); beep();
      if ("Notification" in window && Notification.permission === "granted") { try { new Notification("GETERGETER Alert", { body: msg }); } catch (e) { /* abaikan */ } }
    });
    if (changed) { LS.set("alerts", G.alerts); if (G.tab === "alert") renderAlerts(); G.panes.forEach(markDirty); }
  }
  function beep() {
    try {
      const A = window.AudioContext || window.webkitAudioContext; if (!A) return;
      const ac = beep.ac || (beep.ac = new A()), o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.25);
    } catch (e) { /* abaikan */ }
  }
  function renderAlerts() {
    const el = $("tab-alert"), p = AP(); if (!p) return;
    const px = (G.mini[p.sym] && G.mini[p.sym].c) || (p.candles.length ? p.candles[p.candles.length - 1].c : (pairOf(p.sym) || {}).price);
    const d = digitsOf(p.sym, px);
    const list = G.alerts.slice().sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || b.created - a.created);
    el.innerHTML = `<h3>Alert harga · ${esc(p.sym)}</h3>
      <div class="form"><label>Harga<input type="number" step="any" inputmode="decimal" id="al-price" value="${px != null ? Number(px).toFixed(d) : ""}"></label>
      <label>Catatan<input type="text" id="al-note" maxlength="60" placeholder="mis. EQ range"></label></div>
      <div class="btn-row"><button type="button" class="btn" id="al-add">+ Tambah alert</button><button type="button" class="btn ghost" id="al-perm">Izinkan notifikasi</button></div>
      <div class="err-msg" id="al-err" role="status"></div>
      <div class="note warn">Alert berjalan di browser: hanya berbunyi selama halaman terminal terbuka. Notifikasi 24/7 tetap lewat Telegram engine.</div>
      <h4>Daftar alert</h4>` +
      (list.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Pair</th><th>Harga</th><th>Status</th><th></th></tr></thead><tbody>${list.map((a) => `<tr><td>${esc(a.sym)}</td><td>${fx(a.price, digitsOf(a.sym, a.price))}<div class="muted">${esc(a.note || "")}</div></td><td>${a.done ? `<span class="yl">✓ ${wib(Math.floor(a.done / 1000), "full")}</span>` : `<span class="muted">aktif</span>`}</td><td><button type="button" class="btn ghost" data-del="${a.id}" aria-label="Hapus alert">✕</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Belum ada alert.</p>`);
    $("al-add").addEventListener("click", () => {
      const v = num($("al-price").value);
      if (v == null || v <= 0) { $("al-err").textContent = "Isi harga yang valid (> 0)."; return; }
      G.alerts.push({ id: Date.now() + "" + Math.random().toString(36).slice(2, 6), sym: p.sym, price: v, note: $("al-note").value.trim(), created: Date.now(), done: 0 });
      LS.set("alerts", G.alerts); renderAlerts(); G.panes.forEach(markDirty); toast("Alert ditambahkan.");
    });
    $("al-perm").addEventListener("click", () => {
      if (!("Notification" in window)) { $("al-err").textContent = "Browser ini tidak mendukung notifikasi."; return; }
      Notification.requestPermission().then((r) => { $("al-err").textContent = r === "granted" ? "Notifikasi diizinkan." : "Notifikasi tidak diizinkan; alert tetap tampil + bunyi."; });
    });
    el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { G.alerts = G.alerts.filter((a) => a.id !== b.dataset.del); LS.set("alerts", G.alerts); renderAlerts(); G.panes.forEach(markDirty); }));
  }

  // ============================================================ JOURNAL (lokal, manual)
  function jStats(rows) {
    const done = rows.filter((r) => r.r != null), win = done.filter((r) => r.r > 0);
    const net = done.reduce((s, r) => s + r.r, 0), gw = win.reduce((s, r) => s + r.r, 0), gl = -done.filter((r) => r.r < 0).reduce((s, r) => s + r.r, 0);
    let peak = 0, eq = 0, dd = 0; done.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach((r) => { eq += r.r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); });
    return { n: rows.length, closed: done.length, wr: done.length ? (100 * win.length / done.length).toFixed(1) : "-", net: net.toFixed(2), avg: done.length ? (net / done.length).toFixed(2) : "-", pf: gl ? (gw / gl).toFixed(2) : "-", dd: dd.toFixed(2) };
  }
  function calcR(t) {
    const e = num(t.entry), sl = num(t.sl), x = num(t.exit);
    if (e == null || sl == null || x == null || e === sl) return null;
    const risk = Math.abs(e - sl), pnl = t.side === "LONG" ? x - e : e - x;
    return Math.round(pnl / risk * 100) / 100;
  }
  function renderJournal() {
    const el = $("tab-journal"), p = AP(); if (!p) return;
    const st = jStats(G.journal);
    el.innerHTML = `<h3>Jurnal trading (tersimpan di browser ini)</h3>
      <div class="kv"><div><small>Trade</small><b>${st.n} (${st.closed} selesai)</b></div><div><small>Winrate</small><b>${st.wr}%</b></div>
      <div><small>Net</small><b class="${+st.net >= 0 ? "up" : "dn"}">${st.net}R</b></div><div><small>Profit factor</small><b>${st.pf}</b></div>
      <div><small>Rata-rata</small><b>${st.avg}R</b></div><div><small>Max drawdown</small><b class="dn">${st.dd}R</b></div></div>
      <h4>Catat trade</h4>
      <div class="form">
        <label>Tanggal<input type="date" id="j-date" value="${wib(Math.floor(Date.now() / 1000), "date")}"></label>
        <label>Pair<select id="j-sym">${Object.keys(G.st.pairs).map((s) => `<option ${s === p.sym ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label>
        <label>Arah<select id="j-side"><option>LONG</option><option>SHORT</option></select></label>
        <label>Setup<input type="text" id="j-setup" maxlength="40" placeholder="mis. Sweep + MSS M15"></label>
        <label>Entry<input type="number" step="any" inputmode="decimal" id="j-entry"></label>
        <label>Stop loss<input type="number" step="any" inputmode="decimal" id="j-sl"></label>
        <label>Exit (kosong = masih open)<input type="number" step="any" inputmode="decimal" id="j-exit"></label>
        <label>TF<select id="j-tf">${TFS_CRYPTO.map((t) => `<option ${t === p.tf ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="full">Catatan<textarea id="j-note" rows="2" maxlength="300"></textarea></label>
      </div>
      <div class="btn-row"><button type="button" class="btn" id="j-add">Simpan</button><button type="button" class="btn ghost" id="j-csv">⬇ CSV</button></div>
      <div class="err-msg" id="j-err" role="status"></div>
      <h4>Riwayat</h4>` +
      (G.journal.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Tgl</th><th>Pair</th><th>Arah</th><th>Entry</th><th>Exit</th><th>R</th><th></th></tr></thead><tbody>${G.journal.slice().reverse().map((t) => `<tr title="${esc(t.setup || "")} ${esc(t.note || "")}"><td>${esc(t.date)}</td><td>${esc(t.sym)} <span class="muted">${esc(t.tf || "")}</span></td><td class="${t.side === "LONG" ? "up" : "dn"}">${t.side}</td><td>${esc(t.entry)}</td><td>${t.exit === "" || t.exit == null ? '<span class="muted">open</span>' : esc(t.exit)}</td><td class="${t.r > 0 ? "up" : t.r < 0 ? "dn" : ""}">${t.r == null ? "-" : (t.r > 0 ? "+" : "") + t.r}</td><td><button type="button" class="btn ghost" data-jdel="${t.id}" aria-label="Hapus">✕</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Belum ada catatan. Jurnal ini terpisah dari engine dan hanya tersimpan di browser HP/PC ini – unduh CSV secara berkala sebagai cadangan.</p>`);
    $("j-add").addEventListener("click", () => {
      const t = { id: Date.now() + "", date: $("j-date").value, sym: $("j-sym").value, side: $("j-side").value, setup: $("j-setup").value.trim(), entry: $("j-entry").value, sl: $("j-sl").value, exit: $("j-exit").value, tf: $("j-tf").value, note: $("j-note").value.trim() };
      const e = num(t.entry), sl = num(t.sl), x = t.exit === "" ? null : num(t.exit);
      if (!t.date) return ($("j-err").textContent = "Tanggal wajib diisi.");
      if (e == null || e <= 0 || sl == null || sl <= 0) return ($("j-err").textContent = "Entry dan stop loss wajib angka > 0.");
      if (e === sl) return ($("j-err").textContent = "Entry tidak boleh sama dengan stop loss.");
      if ((t.side === "LONG" && sl > e) || (t.side === "SHORT" && sl < e)) return ($("j-err").textContent = "Stop loss berada di sisi yang salah untuk arah " + t.side + ".");
      if (t.exit !== "" && (x == null || x <= 0)) return ($("j-err").textContent = "Exit harus angka > 0 atau dikosongkan.");
      t.r = calcR(t);
      G.journal.push(t); LS.set("journal", G.journal); renderJournal(); toast("Trade tersimpan.");
    });
    $("j-csv").addEventListener("click", () => {
      const q = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
      const head = ["tanggal", "pair", "tf", "arah", "setup", "entry", "sl", "exit", "r", "catatan"];
      const lines = [head.join(",")].concat(G.journal.map((t) => [t.date, t.sym, t.tf, t.side, t.setup, t.entry, t.sl, t.exit, t.r, t.note].map(q).join(",")));
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv" }));
      a.download = "jurnal_getergeter.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    });
    el.querySelectorAll("[data-jdel]").forEach((b) => b.addEventListener("click", () => { if (!confirm("Hapus catatan trade ini?")) return; G.journal = G.journal.filter((t) => t.id !== b.dataset.jdel); LS.set("journal", G.journal); renderJournal(); }));
  }

  // ============================================================ PANELS (SMC / MTF / AI / STATUS)
  const TABS = ["ringkas", "strategi", "smc", "mtf", "flow", "event", "riwayat", "alert", "journal", "ai", "status"];
  function setTab(t) {
    if (!TABS.includes(t)) t = "ringkas";
    G.tab = t; LS.set("tab", t);
    $("side-tabs").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
    TABS.forEach((x) => ($("tab-" + x).hidden = x !== t));
    if (t === "event" || t === "riwayat" || t === "strategi") loadExtra(AP().sym, false);
    renderPanels();
  }
  function renderPanels() {
    if (!G.st || !AP()) return;
    const t = G.tab;
    const ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && $("tab-" + t) && $("tab-" + t).contains(ae)) return;   // jangan hapus isian/kotak salin yang sedang dipakai
    if (t === "ringkas") renderRingkas(); else if (t === "strategi") renderStrategyPanel(); else if (t === "event") renderEvents(); else if (t === "riwayat") renderRiwayat(); else if (t === "smc") renderSmc(); else if (t === "mtf") renderMtf(); else if (t === "flow") renderFlow();
    else if (t === "alert") renderAlerts(); else if (t === "journal") renderJournal(); else if (t === "ai") renderAi(); else renderStatus();
  }
  const dirCls = (s) => (/bull/i.test(s || "") ? "up" : /bear/i.test(s || "") ? "dn" : "");
  function renderSmc() {
    const p = AP(), el = $("tab-smc"), pr = pairOf(p.sym), a = snapOf(p.sym, p.tf), tfa = pr && pr.tf[p.tf];
    if (!a) { el.innerHTML = `<h3>SMC/ICT canonical · ${esc(p.sym)} ${esc(p.tf)}</h3><p class="muted">${esc((tfa && (tfa.smc_error || tfa.reason)) || "Belum tersedia untuk timeframe ini.")}</p>`; return; }
    const d = digitsOf(p.sym, pr.price), rb = a.range_box, v = a.volatility || {}, ref = a.reference || {};
    const rbStat = (s, age) => esc(s) + (age != null ? ` (${age}c)` : "");
    let h = `<h3>SMC/ICT canonical · ${esc(p.sym)} ${esc(p.tf)}</h3>
      <div class="kv"><div><small>Struktur mekanis</small><b class="${dirCls(a.structure_class)}">${esc(a.structure_class)}</b></div><div><small>Market regime</small><b>${esc(a.market_regime)}</b></div>
      <div><small>Volatilitas</small><b>${esc(v.state || "-")}${v.ratio != null ? " ×" + Number(v.ratio).toFixed(2) : ""}</b></div><div><small>ATR(14)</small><b>${fx(a.atr14, d)}</b></div></div>`;
    if (rb) h += `<h4>Range Box</h4><div class="row"><span>Low – High</span><span>${fx(rb.low, d)} – ${fx(rb.high, d)}</span></div><div class="row"><span>EQ 50%</span><span>${fx(rb.eq, d)}</span></div>
      <div class="row"><span>Posisi harga</span><span>${Number(rb.position_pct).toFixed(1)}% · ${esc(rb.zone)}</span></div><div class="row"><span>Lebar</span><span>${Number(rb.width_pct).toFixed(2)}%${rb.width_atr != null ? " · " + Number(rb.width_atr).toFixed(2) + "×ATR" : ""}${rb.is_too_narrow ? " · Too Narrow" : ""}</span></div>
      <div class="row"><span>Touch High / Low</span><span>${rb.high_touches} (${rbStat(rb.high_status, rb.high_sweep_age)}) / ${rb.low_touches} (${rbStat(rb.low_status, rb.low_sweep_age)})</span></div>`;
    const eqh = (a.equal_highs || []).slice(-4).map((x) => `${fx(x.price, d)} ×${x.count}`).join(" · ") || "-", eql = (a.equal_lows || []).slice(-4).map((x) => `${fx(x.price, d)} ×${x.count}`).join(" · ") || "-";
    h += `<h4>Liquidity pool</h4><div class="row"><span>EQH (BSL)</span><span>${esc(eqh)}</span></div><div class="row"><span>EQL (SSL)</span><span>${esc(eql)}</span></div>`;
    const actF = (a.fvgs || []).filter((x) => !x.filled && !x.inverted), actO = (a.order_blocks || []).filter((x) => x.status === "unmitigated" || x.status === "tapped");
    h += `<h4>POI aktif terdekat harga</h4>`;
    const near = actF.map((z) => Object.assign({ k: "FVG" }, z)).concat(actO.map((z) => Object.assign({ k: "OB" }, z)))
      .sort((x, y) => Math.min(Math.abs(pr.price - x.top), Math.abs(pr.price - x.bottom)) - Math.min(Math.abs(pr.price - y.top), Math.abs(pr.price - y.bottom))).slice(0, 6);
    h += near.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Jenis</th><th>Zona</th><th>Status</th></tr></thead><tbody>${near.map((z) => `<tr><td class="${z.dir === "bull" ? "up" : "dn"}">${z.dir === "bull" ? "Bull" : "Bear"} ${z.k}</td><td>${fx(z.bottom, d)} – ${fx(z.top, d)}</td><td>${esc(z.status)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Tidak ada FVG/OB aktif.</p>`;
    h += `<p class="muted">Total: FVG ${(a.fvgs || []).length} · OB ${(a.order_blocks || []).length} · BPR ${(a.bprs || []).length}</p>`;
    const sig = [a.turtle_soup ? "Turtle Soup: " + a.turtle_soup : null, a.mss ? a.mss.summary : null, a.cisd ? a.cisd.summary : null].filter(Boolean);
    if (sig.length) h += `<h4>Sinyal struktur segar</h4>` + sig.map((s) => `<div class="note">${esc(s)}</div>`).join("");
    if (ref.dealing_range) h += `<h4>Referensi</h4><div class="note">${esc(ref.dealing_range)}</div>${ref.nearest_high ? `<div class="row"><span>Nearest high</span><span>${esc(ref.nearest_high)}</span></div>` : ""}${ref.nearest_low ? `<div class="row"><span>Nearest low</span><span>${esc(ref.nearest_low)}</span></div>` : ""}`;
    h += `<p class="muted">Semua fakta di atas berasal dari engine canonical (update ${wib(G.st.updated_ts, "full")} WIB). Terminal tidak menghitung ulang logika SMC.</p>`;
    el.innerHTML = h;
  }
  function renderMtf() {
    const p = AP(), el = $("tab-mtf"), pr = pairOf(p.sym); if (!pr) return;
    const tfs = ["W", "D", "H4", "H1", "M15", "M5"].concat(isCrypto(p.sym) ? ["M1"] : []);
    const strat = G.st.strategy || {};
    const preset = [strat.bias, strat.setup, strat.confirm].filter(Boolean);
    const cnt = { bull: 0, bear: 0, other: 0 };
    preset.forEach((tf) => { const s = snapOf(p.sym, tf); const c = s ? dirCls(s.structure_class) : ""; if (c === "up") cnt.bull++; else if (c === "dn") cnt.bear++; else cnt.other++; });
    let h = `<h3>Multi-timeframe · ${esc(p.sym)}</h3>
      <div class="note">Preset ${esc(preset.join(" → ") || "-")}: <b class="up">${cnt.bull} Bullish</b> · <b class="dn">${cnt.bear} Bearish</b> · ${cnt.other} Ranging/lainnya<br><span class="muted">Hitungan tampilan dari struktur mekanis tiap TF – bukan sinyal BUY/SELL.</span></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>TF</th><th>Struktur</th><th>Regime</th><th>Range</th><th>Volatilitas</th></tr></thead><tbody>`;
    tfs.forEach((tf) => {
      const s = snapOf(p.sym, tf), a = pr.tf[tf] || {};
      if (!s) { h += `<tr class="click ${tf === p.tf ? "cur" : ""}" data-tf="${tf}"><td><b>${tf}</b></td><td colspan="4" class="muted">${a.bars != null ? `Data ${a.bars}/${a.need || "-"} candle` : "belum tersedia"}</td></tr>`; return; }
      const rb = s.range_box;
      h += `<tr class="click ${tf === p.tf ? "cur" : ""}" data-tf="${tf}"><td><b>${tf}</b>${preset.includes(tf) ? " ★" : ""}</td><td class="${dirCls(s.structure_class)}">${esc(String(s.structure_class).split("/")[0])}</td><td>${esc(s.market_regime)}</td><td>${rb ? Number(rb.position_pct).toFixed(0) + "%" : "-"}</td><td>${esc((s.volatility || {}).state || "-")}</td></tr>`;
    });
    h += `</tbody></table></div><p class="muted">Ketuk baris untuk membuka TF itu di pane aktif. ★ = TF preset engine.</p>`;
    const sigs = [];
    tfs.forEach((tf) => { const s = snapOf(p.sym, tf); if (!s) return; if (s.mss) sigs.push(tf + " · " + s.mss.summary); if (s.cisd) sigs.push(tf + " · " + s.cisd.summary); if (s.turtle_soup) sigs.push(tf + " · Turtle Soup " + s.turtle_soup); });
    if (sigs.length) h += `<h4>Sinyal struktur segar semua TF</h4>` + sigs.map((s) => `<div class="row"><span>${esc(s)}</span></div>`).join("");
    el.innerHTML = h;
    el.querySelectorAll("tr[data-tf]").forEach((tr) => tr.addEventListener("click", () => { if (tfsFor(p.sym).includes(tr.dataset.tf)) setPaneTf(tr.dataset.tf); }));
  }
  function getPrompt(sym) {
    const c = G.prompts[sym];
    if (c && Date.now() - c.ts < 45000) return Promise.resolve(c.text);
    return fetch(`data/prompts/${encodeURIComponent(sym)}.md?t=${Date.now()}`, { cache: "no-store" })
      .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); })
      .then((t) => { if (!t.trim()) throw new Error("prompt kosong"); G.prompts[sym] = { text: t, ts: Date.now() }; return t; });
  }
  function copyText(text, fallbackBox) {
    const c = navigator.clipboard;
    if (c && c.writeText && window.isSecureContext) return c.writeText(text).then(() => true, () => legacyCopy(text, fallbackBox));
    return Promise.resolve(legacyCopy(text, fallbackBox));
  }
  function legacyCopy(text, box) {
    if (!box) return false;
    box.value = text; const dm = box.closest("details"); if (dm) dm.open = true; box.focus(); box.select();
    try { box.setSelectionRange(0, text.length); return document.execCommand("copy"); } catch (e) { return false; }
  }
  // ---- v2: AI tersambung ke Worker (alamat dari config.js atau disimpan di browser) ----
  let aiStatus = null, aiStatusTs = 0, aiStatusUrl = "";
  const aiRes = {}, aiBusy = {};
  const workerUrl = () => String((window.SMC_AI_CONFIG || {}).workerUrl || "").trim().replace(/\/+$/, "");
  function mdLite(text) {        // markdown sederhana -> HTML aman (escape dulu)
    return String(text || "").split("\n").map((line) => {
      let l = esc(line);
      const h = l.match(/^\s{0,3}#{1,6}\s+(.*)$/);
      if (h) return `<h4>${h[1].replace(/\*\*/g, "")}</h4>`;
      l = l.replace(/^(\s*)[*-]\s+/, "$1• ").replace(/\*\*([^*]+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+?)`/g, "<code>$1</code>");
      return l ? `<div>${l}</div>` : "<div>&nbsp;</div>";
    }).join("");
  }
  function aiCheckStatus(force) {
    const w = workerUrl();
    if (!w) return Promise.resolve(null);
    if (!force && aiStatus && aiStatusUrl === w && Date.now() - aiStatusTs < 60000) return Promise.resolve(aiStatus);
    return fetch(w + "/api/ai/status", { cache: "no-store" }).then((r) => r.json())
      .then((j) => { aiStatus = j; aiStatusTs = Date.now(); aiStatusUrl = w; return j; })
      .catch(() => { aiStatus = { ok: false, unreachable: true }; aiStatusTs = Date.now(); aiStatusUrl = w; return aiStatus; });
  }
  function renderAi() {
    const p = AP(), el = $("tab-ai"), pr = pairOf(p.sym), meta = (pr && pr.smc_canonical) || {}, prm = meta.prompt || {};
    const worker = workerUrl(), fromFile = !!(window.SMC_AI_CONFIG || {}).fromFile, res = aiRes[p.sym];
    el.innerHTML = `<h3>Prompt & Analisis AI · ${esc(p.sym)}</h3>
      <div class="kv"><div><small>Preset</small><b>${esc(meta.preset || "-")}</b></div><div><small>Prompt</small><b class="${prm.ready ? "up" : "dn"}">${prm.ready ? "READY" : "BELUM SIAP"}</b></div>
      <div><small>Ukuran</small><b>${prm.bytes ? Math.round(prm.bytes / 1024) + " KB" : "-"}</b></div><div><small>AI otomatis</small><b id="ai-st">${worker ? "memeriksa…" : "belum tersambung"}</b></div></div>
      ${prm.error ? `<div class="note warn">${esc(prm.error)}</div>` : ""}
      <div class="btn-row"><button type="button" class="btn" id="ai-run" disabled>🤖 Analisis AI</button>
        <button type="button" class="btn ghost" id="ai-copy" ${prm.ready ? "" : "disabled"}>Salin Prompt</button>
        <button type="button" class="btn ghost" data-open="https://copilot.microsoft.com/" ${prm.ready ? "" : "disabled"}>Salin & buka Copilot</button>
        <button type="button" class="btn ghost" data-open="https://gemini.google.com/app" ${prm.ready ? "" : "disabled"}>Salin & buka Gemini</button>
        <button type="button" class="btn ghost" data-open="https://chatgpt.com/" ${prm.ready ? "" : "disabled"}>Salin & buka ChatGPT</button></div>
      <div class="muted" id="ai-msg" role="status" aria-live="polite">${aiBusy[p.sym] ? "Menganalisis… (10–30 detik)" : ""}</div>
      <details id="ai-manual"><summary>Pilih manual (jika salin otomatis diblokir browser)</summary>
        <textarea id="ai-box" class="prompt-pre" rows="8" readonly aria-label="Prompt ${esc(p.sym)}" placeholder="Memuat prompt…"></textarea>
        <div class="btn-row"><button type="button" class="btn ghost" id="ai-selall">Pilih semua</button></div></details>
      ${res ? `<div class="note"><b>Hasil AI</b> · ${esc(res.provider || "-")}${res.cached ? " (cache)" : ""} · ${wib(Math.floor((res.at || Date.now()) / 1000), "full")} WIB
        <div class="btn-row"><button type="button" class="btn ghost" id="ai-copy-res">Salin hasil</button><button type="button" class="btn ghost" id="ai-clear">Tutup</button></div></div>
        <div class="ai-out" id="ai-out">${mdLite(res.text)}</div>` : ""}
      <details><summary>Pratinjau prompt</summary><pre class="prompt-pre" id="ai-prev">Memuat…</pre></details>
      <h4>Sambungan Worker AI</h4>
      ${fromFile ? `<p class="muted">Alamat dari <code>config.js</code>: ${esc(worker)}</p>` :
        `<div class="form"><label class="full">URL Worker (mis. https://alert-me.akun.workers.dev)<input type="url" id="ai-url" inputmode="url" autocomplete="off" placeholder="https://….workers.dev" value="${esc(worker)}"></label></div>
        <div class="btn-row"><button type="button" class="btn ghost" id="ai-url-save">Simpan & tes</button>${worker ? `<button type="button" class="btn ghost" id="ai-url-del">Hapus</button>` : ""}</div>
        <p class="muted">Tersimpan di browser ini saja. Agar berlaku di semua perangkat, isi <code>WORKER_URL</code> di <code>docs/config.js</code>.</p>`}
      <div class="note">AI hanya menafsirkan fakta canonical engine (HTF/MTF/LTF + Quarterly Theory); logika SMC tidak berubah. Batas: 1 analisis per pair tiap 2 menit, 20 per jam. Bukan nasihat keuangan. Di Telegram: <code>/ai ${esc(p.sym.toLowerCase())}</code></div>`;
    const msg = (t) => { const m = $("ai-msg"); if (m) m.textContent = t; };
    const fillBox = (t) => { const b = $("ai-box"); if (b && !b.value) b.value = t; };
    if (prm.ready) getPrompt(p.sym).then((t) => { fillBox(t); const pv = $("ai-prev"); if (pv) pv.textContent = t.slice(0, 6000) + (t.length > 6000 ? "\n…" : ""); }, (e) => { const pv = $("ai-prev"), b = $("ai-box"); if (pv) pv.textContent = "Gagal memuat: " + e.message; if (b) b.placeholder = "Prompt gagal dimuat: " + e.message; });
    else { $("ai-prev").textContent = "Prompt belum siap (menunggu data HTF/MTF/LTF cukup)."; $("ai-box").placeholder = "Prompt belum siap (menunggu data HTF/MTF/LTF cukup)."; }
    const selAll = () => { const b = $("ai-box"); if (!b || !b.value) return; $("ai-manual").open = true; b.focus(); b.select(); try { b.setSelectionRange(0, b.value.length); } catch (e) { /* abaikan */ } };
    $("ai-selall").addEventListener("click", selAll);
    const doCopy = (after) => {
      msg("Menyalin…");
      getPrompt(p.sym).then((t) => copyText(t, $("ai-box"))).then((ok) => { msg(ok ? "Prompt tersalin." : "Salin otomatis diblokir – teks sudah terpilih, tekan lama lalu Salin."); if (ok && after) after(); }, (e) => msg("Prompt belum tersedia: " + e.message));
    };
    $("ai-copy").addEventListener("click", () => doCopy());
    el.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => {
      const url = b.dataset.open, c = G.prompts[p.sym];
      if (c) {
        copyText(c.text, $("ai-box")).then((ok) => msg(ok ? "Prompt tersalin – tempel di tab AI yang terbuka." : "Salin otomatis diblokir – teks sudah terpilih, tekan lama lalu Salin."));
        window.open(url, "_blank", "noopener");
      } else doCopy(() => window.open(url, "_blank", "noopener"));
    }));
    if (res) {
      $("ai-copy-res").addEventListener("click", () => copyText(res.text, $("ai-box")).then((ok) => msg(ok ? "Hasil AI tersalin." : "Salin diblokir browser.")));
      $("ai-clear").addEventListener("click", () => { delete aiRes[p.sym]; renderAi(); });
    }
    if (!fromFile) {
      $("ai-url-save").addEventListener("click", () => {
        const v = String($("ai-url").value || "").trim().replace(/\/+$/, "");
        if (!/^https:\/\/[a-z0-9.-]+(\/[\w.-]*)*$/i.test(v)) { msg("URL tidak valid. Contoh: https://alert-me.akun.workers.dev"); return; }
        LS.set("worker_url", v); window.SMC_AI_CONFIG = { workerUrl: v, fromFile: false };
        aiStatus = null; msg("Menyimpan & mengetes…"); aiCheckStatus(true).then(() => renderAi());
      });
      const del = $("ai-url-del");
      if (del) del.addEventListener("click", () => { LS.set("worker_url", ""); window.SMC_AI_CONFIG = { workerUrl: "", fromFile: false }; aiStatus = null; renderAi(); });
    }
    if (!worker) { msg("Analisis AI belum tersambung: isi WORKER_URL di docs/config.js atau isi URL Worker di bawah."); return; }
    aiCheckStatus(false).then((s) => {
      const stEl = $("ai-st"), run = $("ai-run"); if (!stEl || !run) return;
      if (!s || s.unreachable) { stEl.textContent = "Worker tidak terjangkau"; stEl.className = "dn"; msg("Worker tidak terjangkau: cek URL Worker dan Variable AI_ALLOWED_ORIGIN (harus sama persis dengan " + location.origin + ")."); return; }
      const prov = Object.entries(s.providers || {}).filter(([, v]) => v).map(([k]) => k).join(", ");
      stEl.textContent = s.enabled ? `aktif (${prov || "tanpa key"})` : "terkunci";
      stEl.className = s.enabled && prov ? "up" : "dn";
      run.disabled = !(s.enabled && prov && prm.ready) || !!aiBusy[p.sym];
      if (run.disabled && !aiBusy[p.sym]) msg(!s.enabled ? "Analisis AI terkunci: Variable Worker AI_ENABLED belum true." : !prov ? "Analisis AI terkunci: belum ada API key (GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY) di Worker." : "Prompt pair ini belum siap.");
    });
    $("ai-run").addEventListener("click", () => {
      const sym = p.sym;
      if (aiBusy[sym]) return;
      aiBusy[sym] = true; $("ai-run").disabled = true; msg("Menganalisis… (10–30 detik)");
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 45000);
      fetch(worker + "/api/ai/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ symbol: sym }), signal: ctl.signal })
        .then((r) => r.json().catch(() => ({ ok: false, error: "Jawaban Worker bukan JSON (HTTP " + r.status + ")" })))
        .then((j) => {
          if (j.ok) { aiRes[sym] = { text: j.text, provider: j.provider, cached: j.cached, at: Date.now() }; toast("Analisis AI " + sym + " selesai."); }
          else {
            const tried = (j.tried || []).map((t) => t.provider + ": " + (t.ok ? "ok" : t.error)).join(" · ");
            aiRes[sym + "_err"] = (j.error || "Analisis AI gagal.") + (tried ? " (" + tried + ")" : "");
          }
        })
        .catch((e) => { aiRes[sym + "_err"] = e && e.name === "AbortError" ? "Waktu habis (45 dtk). Coba lagi atau pakai Salin Prompt." : "Tidak bisa menghubungi Worker (cek URL / AI_ALLOWED_ORIGIN)."; })
        .then(() => {
          clearTimeout(timer); aiBusy[sym] = false;
          if (G.tab === "ai" && AP().sym === sym) {
            renderAi();
            if (aiRes[sym + "_err"]) { msg("⚠️ " + aiRes[sym + "_err"]); delete aiRes[sym + "_err"]; }
          }
        });
    });
  }
  // ============================================================ v3: PANEL DARI DASHBOARD KLASIK (tampilan saja)
  // Ringkasan/keputusan, detail canonical, tabel info (pine), Market Intelligence, Monitoring Events, Riwayat & Backtest.
  // Dibaca dari state.json, monitor_{SYM}.json, journal_{SYM}.json – tidak ada perhitungan SMC ulang.
  const shortT = (t) => String(t || "-").split(" (")[0];
  const sigB = (s) => `<span class="sig ${esc(s || "WAIT")}">${esc(s || "WAIT")}</span>`;
  const clsD = (t) => (t === "Bullish" || t === "bull" ? "up" : t === "Bearish" || t === "bear" ? "dn" : "");
  const modeIs = (m) => !!(G.st && G.st.mode === m);
  G.extra = {};
  async function loadExtra(sym, force) {
    const X = G.extra[sym] || (G.extra[sym] = {});
    if (X.busy || (X.done && !force)) return X;
    X.busy = true;
    const [mon, jr, sj] = await Promise.all([getJSON(`data/monitor_${sym}.json`).catch(() => null), getJSON(`data/journal_${sym}.json`).catch(() => null), getJSON(`data/strategy_journal_${sym}.json`).catch(() => null)]);
    X.mon = mon; X.journal = jr; X.strategyJournal = sj; X.done = true; X.busy = false;
    if (AP() && AP().sym === sym && (G.tab === "event" || G.tab === "riwayat" || G.tab === "strategi")) renderPanels();
    return X;
  }
  function centerOnTime(t) {
    const p = AP(); if (!p || !p.candles.length) return;
    let i = p.candles.findIndex((k) => k.t >= t); if (i < 0) i = p.candles.length - 1;
    p.view.off = plotW(p) / p.view.sp / 2 - (p.candles.length - 1 - i); p.view.ym = null; markDirty(p);
    const mb = document.querySelector('#mnav [data-m="chart"]'); if (mb && getComputedStyle($("mnav")).display !== "none") mb.click();
  }
  function jumpTf(tf, t) {
    const p = AP();
    if (tf && tf !== p.tf && tfsFor(p.sym).includes(tf)) { setPaneTf(tf); setTimeout(() => centerOnTime(t), 1500); } else centerOnTime(t);
  }
  function strategyStats(rows) {
    const done = rows.filter((r) => r.status === "WIN" || r.status === "LOSS"), wins = done.filter((r) => r.result_r > 0);
    const gw = wins.reduce((s, r) => s + r.result_r, 0), gl = -done.filter((r) => r.result_r < 0).reduce((s, r) => s + r.result_r, 0), net = gw - gl;
    let eq = 0, peak = 0, dd = 0, loss = 0, maxLoss = 0;
    done.slice().sort((a, b) => (a.exit_t || 0) - (b.exit_t || 0)).forEach((r) => { eq += r.result_r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); loss = r.result_r < 0 ? loss + 1 : 0; maxLoss = Math.max(maxLoss, loss); });
    return { total: rows.length, closed: done.length, open: rows.length - done.length, wr: done.length ? 100 * wins.length / done.length : null,
      net, exp: done.length ? net / done.length : null, pf: gl ? gw / gl : null, dd, maxLoss };
  }
  function renderStrategyPanel() {
    const p = AP(), el = $("tab-strategi"), pr = pairOf(p.sym), mode = G.strategy, allMeta = pr && pr.strategies || {}, meta = allMeta[mode.toLowerCase()] || {};
    const X = G.extra[p.sym];
    if (mode === "SMC") {
      el.innerHTML = `<h3>Dashboard strategi · SMC canonical</h3><div class="big">${sigB("ANALYSIS")}</div>
        <div class="note">SMC menampilkan fakta canonical tanpa keputusan BUY/SELL. Pilih <b>BOS</b> atau <b>BBMA</b> pada pemilih di atas chart untuk melihat sinyal dan rekap paper.</div>
        <p class="muted">Pemilih hanya mengganti layer dan panel dashboard; logika SMC canonical tidak dihitung ulang atau diubah.</p>`;
      return;
    }
    if (!X || !X.done) { el.innerHTML = `<h3>Dashboard strategi · ${esc(mode)}</h3><p class="muted">Memuat jurnal strategi…</p>`; loadExtra(p.sym, false); return; }
    const J = X.strategyJournal, source = LS.get("strategy_source", "paper");
    let rows = J && J.signals ? J.signals.filter((r) => r.family === mode && (source === "all" || r.source === source)) : [];
    const st = strategyStats(rows), buySt = strategyStats(rows.filter((r) => r.signal === "BUY")), sellSt = strategyStats(rows.filter((r) => r.signal === "SELL")), d = digitsOf(p.sym, pr && pr.price);
    let current = null, note = meta.note || "";
    if (mode === "BOS") current = meta.latest_signal || null;
    else current = (meta.timeframes || {})[p.tf] || null;
    const curSignal = mode === "BBMA" ? (current && current.signal) : (meta.signal || "WAIT");
    let h = `<h3>Dashboard strategi · ${esc(mode)} · ${esc(p.sym)}</h3>
      <div class="big">${sigB(curSignal || "WAIT")}<span>${mode === "BBMA" && current && current.setup ? esc(current.setup) : ""}</span></div>
      <div class="muted">Chart ${esc(p.tf)} · ${esc(note)}</div>`;
    if (mode === "BOS") {
      const rules = meta.rules || [];
      h += rules.length ? `<h4>Aturan aktif</h4>` + rules.map((r) => `<div class="row"><span>${esc(r.key)}</span><span>${esc(r.tf)} · ${esc(r.scope)} · ${esc(r.status)}</span></div>`).join("") : `<div class="note warn">Tidak ada aturan BOS tervalidasi yang diaktifkan untuk pair ini.</div>`;
      if (current) h += `<div class="note"><b>Sinyal terakhir ${esc(current.signal)} · ${esc(current.strategy)}</b><div>Entry ${fx(current.entry, d)} · SL ${fx(current.sl, d)} · TP ${fx(current.tp2, d)} · RR ${current.rr}</div><div class="muted">${wib(current.close_t, "full")} WIB · H4 aligned ${current.h4_aligned ? "ya" : "tidak"} · displacement ${current.displacement ? "ya" : "tidak"}</div></div>`;
    } else if (current) {
      const v = current.values || {};
      h += `<div class="kv"><div><small>Setup saat ini</small><b>${esc(current.setup || "WAIT")}</b></div><div><small>Trend BBMA</small><b>${esc(current.trend || "-")}</b></div>
        <div><small>BB upper / lower</small><b>${fx(v.bb_upper, d)} / ${fx(v.bb_lower, d)}</b></div><div><small>EMA50</small><b>${fx(v.ema50, d)}</b></div></div>`;
    } else h += `<div class="note warn">BBMA tersedia pada M15, H1, dan H4. Pilih salah satu timeframe tersebut.</div>`;
    h += `<h4>Rekap hasil ${source === "paper" ? "paper/forward" : source === "historical" ? "historis rekonstruksi" : "gabungan"}</h4>
      <div class="btn-row"><select id="strat-source" aria-label="Sumber rekap"><option value="paper" ${source === "paper" ? "selected" : ""}>Paper/forward</option><option value="historical" ${source === "historical" ? "selected" : ""}>Historis rekonstruksi</option><option value="all" ${source === "all" ? "selected" : ""}>Gabungan</option></select><button type="button" class="btn ghost" id="strat-csv">⬇ CSV</button></div>
      <div class="kv"><div><small>Sinyal (selesai/open)</small><b>${st.total} (${st.closed}/${st.open})</b></div><div><small>Win rate</small><b>${st.wr == null ? "-" : st.wr.toFixed(1) + "%"}</b></div>
      <div><small>Net / Expectancy</small><b class="${st.net >= 0 ? "up" : "dn"}">${st.net.toFixed(2)}R / ${st.exp == null ? "-" : st.exp.toFixed(3) + "R"}</b></div><div><small>PF / Max DD</small><b>${st.pf == null ? "-" : st.pf.toFixed(2)} / <span class="dn">${st.dd.toFixed(2)}R</span></b></div></div>
      <div class="row"><span>Losing streak maksimum</span><span>${st.maxLoss}</span></div>
      <div class="row"><span>BUY: sinyal / win rate / Net R</span><span>${buySt.total} / ${buySt.wr == null ? "-" : buySt.wr.toFixed(1) + "%"} / <b class="${buySt.net >= 0 ? "up" : "dn"}">${buySt.net.toFixed(2)}R</b></span></div>
      <div class="row"><span>SELL: sinyal / win rate / Net R</span><span>${sellSt.total} / ${sellSt.wr == null ? "-" : sellSt.wr.toFixed(1) + "%"} / <b class="${sellSt.net >= 0 ? "up" : "dn"}">${sellSt.net.toFixed(2)}R</b></span></div>
      ${rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>WIB</th><th>Strategi</th><th>Sinyal</th><th>Entry/SL/TP</th><th>Hasil</th></tr></thead><tbody>${rows.slice().reverse().slice(0, 150).map((r) => `<tr class="click" data-t="${r.t}" data-tf="${esc(r.tf)}"><td>${wib(r.close_t, "full")}</td><td>${esc(r.strategy)}<div class="muted">${esc(r.model || r.setup || "")}</div></td><td>${sigB(r.signal)}</td><td>${fx(r.entry, d)}<div class="muted">${fx(r.sl, d)} / ${fx(r.tp2, d)}</div></td><td>${r.status === "OPEN" ? '<span class="muted">OPEN</span>' : `<b class="${r.result_r > 0 ? "up" : "dn"}">${r.result_r > 0 ? "+" : ""}${r.result_r}R</b>${r.ambig ? " ⚠" : ""}`}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Belum ada sinyal untuk filter ini.</p>`}
      <div class="note warn">Paper journal memakai OHLC close dari provider; spread, slippage, komisi, dan urutan tick tidak tersedia. Jika SL dan TP tersentuh pada candle yang sama, hasil dihitung LOSS.</div>`;
    el.innerHTML = h;
    $("strat-source").addEventListener("change", (e) => { LS.set("strategy_source", e.target.value); renderStrategyPanel(); });
    $("strat-csv").addEventListener("click", () => csvDl(`strategi_${p.sym}_${mode}_${source}.csv`, ["waktu_wib", "symbol", "family", "strategy", "tf", "signal", "entry", "sl", "tp", "rr", "source", "status", "result_r", "ambig"], rows.map((r) => [wib(r.close_t, "full"), r.symbol, r.family, r.strategy, r.tf, r.signal, r.entry, r.sl, r.tp2, r.rr, r.source, r.status, r.result_r, r.ambig])));
    el.querySelectorAll("tr[data-t]").forEach((tr) => tr.addEventListener("click", () => jumpTf(tr.dataset.tf, +tr.dataset.t)));
  }
  function renderRingkas() {
    const p = AP(), el = $("tab-ringkas"), pr = pairOf(p.sym); if (!pr) return;
    const st = G.st, d = digitsOf(p.sym, pr.price), a = (pr.tf || {})[p.tf] || {}, sm = a.smc || {}, strat = st.strategy || {};
    const meta = pr.smc_canonical || {}, prm = meta.prompt || {}, ov = pr.overall || {};
    const src = pr.market === "crypto" ? "Binance" : (((st.sources || {}).twelvedata || {}).symbols || []).includes(p.sym) ? "Twelve Data" : "RealMarketAPI";
    let h;
    if (modeIs("analysis")) h = `<h3>Analisis ${esc(p.sym)} (${esc(strat.bias || "-")} → ${esc(strat.setup || "-")} → ${esc(strat.confirm || "-")})</h3>
      <div class="big">${fx(pr.price, d)} ${sigB("ANALYSIS")}</div><div class="muted">${src} · fakta mekanis smc-prompt canonical · ${wib(pr.last_ts, "full")} WIB</div>
      <div class="note">Tidak ada keputusan BUY/SELL otomatis. ${prm.ready ? "Prompt canonical siap (tab AI)." : "Prompt menunggu data HTF/MTF/LTF cukup."}</div>`;
    else if (modeIs("monitor")) {
      const last = ((pr.monitor || {}).last || []).slice(-5).reverse();
      h = `<h3>Monitoring ${esc(p.sym)} · FVG/OB</h3><div class="big">${fx(pr.price, d)} ${sigB("MONITOR")}</div>
        <div class="muted">Sinyal BUY/SELL dinonaktifkan – engine mencatat kejadian ${esc((st.monitor || {}).tf || "M15")} untuk cek manual.</div>
        ${last.length ? `<h4>Kejadian terakhir</h4>` + last.map((e) => `<div class="row"><span class="${clsD(e.dir)}">${wib(e.close_t)} ${esc(e.title)}</span><span class="muted">${esc(e.notif || "")}</span></div>`).join("") : ""}`;
    } else h = `<h3>Mode kompatibilitas ${esc(p.sym)}</h3><div class="big">${fx(pr.price, d)} ${sigB(ov.signal)}</div><div class="note">${esc(ov.summary || "")}</div>`;
    // tabel info (setara pine-table dashboard klasik)
    const bias = (pr.tf || {})[strat.bias] || {}, e = (a.events || []).slice(-1)[0], sw = (a.sweeps || []).slice(-1)[0];
    const rows = [["Swing", (a.swing_structure || "-").toUpperCase(), clsD(a.swing_structure)], ["Internal", (a.internal_structure || "-").toUpperCase(), clsD(a.internal_structure)],
      ["HTF " + (strat.bias || "-"), bias.enough ? shortT(bias.trend).toUpperCase() : "DATA KURANG", clsD(bias.trend)],
      ["Event", e ? `${e.label || e.type} ${e.dir === "bull" ? "▲" : "▼"} ${fx(e.level, d)}` : "-", e ? clsD(e.dir) : ""],
      ["Sweep", sw ? `${sw.dir === "bull" ? "Low" : "High"} ${fx(sw.level, d)}` : "-", ""],
      ["MA 20/50", a.ma20 != null && a.ma50 != null ? (a.ma20 > a.ma50 ? "NAIK" : "TURUN") : "-", a.ma20 != null && a.ma50 != null ? (a.ma20 > a.ma50 ? "up" : "dn") : ""],
      ["RSI(14)", a.rsi ?? "-", ""], ["ATR14 / ATR200", fx(a.atr14 ?? a.atr, d) + " / " + fx(a.atr200, d), ""],
      ["Lokasi", String(a.premium_discount || "-").replace("_", " "), ""], ["FVG / OB aktif", (a.fvg || []).length + " / " + (a.ob || []).length, ""]];
    if (a.flow) rows.push(["Buy vol 20", a.flow.buy_pct.toFixed(0) + "%", a.flow.buy_pct >= 50 ? "up" : "dn"]);
    if (pr.book && pr.book["imb_0.5"] != null) rows.push(["Book ±0,5%", "bid " + pr.book["imb_0.5"].toFixed(0) + "%", pr.book["imb_0.5"] >= 50 ? "up" : "dn"]);
    if (modeIs("analysis")) rows.push(["Regime", sm.market_regime || "-", ""]);
    else if (!modeIs("monitor")) { rows.push(["Setup " + p.tf, a.signal || "WAIT", a.signal === "BUY" ? "up" : a.signal === "SELL" ? "dn" : ""]); rows.push(["Keputusan", ov.signal || "-", ""]); }
    h += `<h4>Info ${esc(p.sym)} ${esc(p.tf)}</h4>` + rows.map(([k, v, c]) => `<div class="row"><span>${esc(k)}</span><span class="${c}">${esc(v)}</span></div>`).join("");
    // detail canonical
    const lc = a.last_candle || {};
    if (lc.t) h += `<h4>${modeIs("analysis") ? "Fakta canonical" : "Detail"} ${esc(p.tf)}</h4><div class="muted">Candle close ${wib(lc.t, "full")}: O ${fx(lc.o, d)} · H ${fx(lc.h, d)} · L ${fx(lc.l, d)} · C ${fx(lc.c, d)} <b class="${clsD(lc.dir)}">${esc(lc.dir || "")}</b></div>`;
    if (!modeIs("monitor") && !modeIs("analysis") && (a.checklist || []).length) h += a.checklist.map(([ok, t]) => `<div class="row"><span>${ok === null ? "–" : ok ? "✅" : "❌"} ${esc(t)}</span></div>`).join("") + (a.reason ? `<div class="note">${esc(a.reason)}</div>` : "");
    const z = (arr, k) => (arr || []).slice(-4).map((x) => `<div class="row"><span class="${clsD(x.dir)}">${x.dir === "bull" ? "Bull" : "Bear"} ${x.scope === "internal" ? "i" : x.scope === "swing" ? "s" : ""}${k}${x.context ? " ★" : ""}</span><span>${fx(x.bottom, d)} – ${fx(x.top, d)} · ${esc(x.status || x.filter_mode || "")}</span></div>`).join("");
    h += z(a.ob, "OB") + z(a.fvg, "FVG");
    const act = (a.zones || []).filter((q) => !q.end_t).slice(-5).reverse();
    if (!modeIs("monitor") && act.length) h += `<h4>Zona BUY/SELL (skor maks 10)</h4>` + act.map((q) => `<div class="note ${q.dir === "bull" ? "" : "warn"}"><b>${esc(q.side)} ${esc(q.stage)}</b> ${q.score}/10 · ${esc(q.kind)} ${fx(q.bottom, d)} – ${fx(q.top, d)}<div class="muted">${esc((q.reasons || []).filter((r) => r[0]).map((r) => r[1]).join(" · "))} · invalid bila close ${q.dir === "bull" ? "&lt;" : "&gt;"} ${fx(q.invalidation, d)}</div></div>`).join("");
    // market intelligence
    const x = pr.intel;
    if (x) {
      const c = x.confidence || {}, m = x.mtf || {}, r = (x.regime || {})[x.primary_tf] || {}, hh = x.data_health || {};
      h += `<h4>Market Intelligence · ${esc(x.primary_tf || "-")}</h4><div class="kv"><div><small>Regime</small><b>${esc(r.state || "-")}</b></div><div><small>MTF</small><b>${esc(m.direction || "-")} ${m.alignment ?? 0}%</b></div>
        <div><small>Confidence</small><b>${c.value ?? 0}/100</b></div><div><small>Decision</small><b>${esc(c.decision || "NO_EDGE")}</b></div></div>
        <p class="muted">Confidence = context score, bukan probabilitas menang. Coverage ${(100 * (hh.coverage || 0)).toFixed(1)}% · ${hh.complete ? "complete" : "incomplete"}.</p>` +
        (x.liquidity || []).map((q) => `<div class="row"><span>${esc(q.name)} <span class="muted">(${esc(q.kind)})</span></span><span>${fx(q.price, d)} · <b>${esc(q.status)}</b></span></div>`).join("");
    }
    if (meta.quarterly_context) h += `<details><summary>Konteks Quarterly Theory</summary><pre class="prompt-pre">${esc(meta.quarterly_context)}</pre></details>`;
    el.innerHTML = h;
  }
  const EV_NAME = { STRUCTURE: "Struktur", SWEEP: "Sweep", FVG_NEW: "FVG baru", OB_NEW: "OB baru", OB_FVG_OVERLAP: "OB+FVG", CONFLUENCE: "Confluence", HTF_POI: "HTF POI" };
  const EV_KEY = ["STRUCTURE", "SWEEP", "OB_FVG_OVERLAP", "CONFLUENCE", "HTF_POI"];
  const POI_ST = { POI: "🟡 POI", CHOCH: "🟠 CHoCH", CONFIRMED: "🟢 Confirmed", INVALID: "❌ Invalid" };
  const csvDl = (name, head, rows) => {
    const q = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + [head.join(",")].concat(rows.map((r) => r.map(q).join(","))).join("\n")], { type: "text/csv" }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  function renderEvents() {
    const p = AP(), el = $("tab-event"), X = G.extra[p.sym], cfg = G.st.monitor || {}, d = digitsOf(p.sym, (pairOf(p.sym) || {}).price);
    if (!X || !X.done) { el.innerHTML = `<h3>Monitoring Events ${esc(p.sym)}</h3><p class="muted">Memuat…</p>`; loadExtra(p.sym, false); return; }
    const mon = X.mon;
    if (!mon) { el.innerHTML = `<h3>Monitoring Events ${esc(p.sym)}</h3><p class="muted">${(cfg.symbols || []).includes(p.sym) ? "Belum ada data kejadian (menunggu run engine)." : "Monitoring aktif untuk: " + esc((cfg.symbols || []).join(", ") || "-") + " (Variable MONITOR_SYMBOLS)."}</p>`; return; }
    const f = G.evFilter || "key", cnt = {}; mon.events.forEach((e) => (cnt[e.type] = (cnt[e.type] || 0) + 1));
    const rows = mon.events.filter((e) => f === "all" ? true : f === "key" ? EV_KEY.includes(e.type) : e.type === f).slice().reverse();
    el.innerHTML = `<h3>Monitoring Events ${esc(p.sym)} · ${esc(mon.tf)}</h3>
      <div class="btn-row"><select id="ev-filter" aria-label="Filter kejadian"><option value="key" ${f === "key" ? "selected" : ""}>Penting</option><option value="all" ${f === "all" ? "selected" : ""}>Semua</option>${Object.keys(EV_NAME).map((t) => `<option value="${t}" ${f === t ? "selected" : ""}>${esc(EV_NAME[t])} (${cnt[t] || 0})</option>`).join("")}</select><button type="button" class="btn ghost" id="ev-csv">⬇ CSV</button></div>
      <p class="muted">Kejadian untuk cek manual – bukan sinyal entry. Notif: ${esc((cfg.notify || []).join(", "))} · confluence ≥ ${cfg.confluence_min ?? "-"}/6. Ketuk baris → chart ${esc(mon.tf)} lompat ke candle.</p>
      ${rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>WIB</th><th>Kejadian</th><th>Close</th><th>Notif</th></tr></thead><tbody>${rows.slice(0, 300).map((e) => `<tr data-t="${e.t}"><td>${wib(e.close_t, "full")}</td><td class="${clsD(e.dir)}"><b>${esc(EV_NAME[e.type] || e.type)}</b> ${e.dir === "bull" ? "▲" : "▼"} ${esc(e.title)}${e.stage ? ` · ${esc(POI_ST[e.stage] || e.stage)}` : ""}<div class="muted">${esc((e.why || []).join(" · "))}</div></td><td>${fx(e.price, d)}</td><td>${esc(e.notif || "-")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Belum ada kejadian untuk filter ini.</p>`}`;
    $("ev-filter").addEventListener("change", (e) => { G.evFilter = e.target.value; renderEvents(); });
    $("ev-csv").addEventListener("click", () => csvDl(`events_${p.sym}.csv`, ["waktu_wib", "tipe", "arah", "kejadian", "close", "detail", "notif"], rows.slice().reverse().map((e) => [wib(e.close_t, "full"), e.type, e.dir, e.title, e.price, (e.why || []).join(" | "), e.notif])));
    el.querySelectorAll("tr[data-t]").forEach((tr) => tr.addEventListener("click", () => jumpTf(mon.tf, +tr.dataset.t)));
  }
  function renderRiwayat() {
    const p = AP(), el = $("tab-riwayat"), X = G.extra[p.sym], d = digitsOf(p.sym, (pairOf(p.sym) || {}).price), strat = G.st.strategy || {};
    if (!X || !X.done) { el.innerHTML = `<h3>Riwayat Sinyal & Backtest ${esc(p.sym)}</h3><p class="muted">Memuat…</p>`; loadExtra(p.sym, false); return; }
    const J = X.journal, tfl = tfsFor(p.sym), pm = LS.get("res_mode", "full") === "pm";
    let f = G.histFilter || "entries"; if (f !== "entries" && !tfl.includes(f)) f = "entries";
    const res = (r) => pm && r.status_pm ? { st: r.status_pm, r: r.result_pm_r, exit: r.exit_t_pm } : { st: r.status, r: r.result_r, exit: r.exit_t };
    const rows = !J ? [] : f === "entries" ? (J.entries || []).slice().reverse() : (J.setups || []).filter((r) => r.tf === f).reverse();
    const R = rows.map((r) => ({ r, x: res(r) })), done = R.filter((o) => o.x.st !== "OPEN" && o.x.r != null), win = done.filter((o) => o.x.r > 0);
    const gw = win.reduce((s, o) => s + o.x.r, 0), gl = -done.filter((o) => o.x.r < 0).reduce((s, o) => s + o.x.r, 0);
    let peak = 0, eq = 0, dd = 0; done.slice().sort((a, b) => (a.x.exit || 0) - (b.x.exit || 0)).forEach((o) => { eq += o.x.r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); });
    el.innerHTML = `<h3>Riwayat Sinyal & Backtest ${esc(p.sym)}</h3>
      <div class="btn-row"><select id="hs-f" aria-label="Filter riwayat"><option value="entries">Entry top-down (${esc(strat.bias || "-")}→${esc(strat.setup || "-")}→${esc(strat.confirm || "-")})</option>${tfl.map((t) => `<option value="${t}" ${t === f ? "selected" : ""}>Setup ${t}</option>`).join("")}</select>
      <select id="hs-m" aria-label="Mode hasil"><option value="full" ${pm ? "" : "selected"}>Posisi penuh TP2/SL</option><option value="pm" ${pm ? "selected" : ""}>50% TP1 + SL ke BE</option></select><button type="button" class="btn ghost" id="hs-csv">⬇ CSV</button></div>
      <div class="kv"><div><small>Sinyal (selesai/open)</small><b>${rows.length} (${done.length}/${rows.length - done.length})</b></div><div><small>Winrate</small><b>${done.length ? (100 * win.length / done.length).toFixed(1) : "-"}%</b></div>
      <div><small>Net</small><b class="${gw - gl >= 0 ? "up" : "dn"}">${(gw - gl).toFixed(2)}R</b></div><div><small>Profit factor · Max DD</small><b>${gl ? (gw / gl).toFixed(2) : "-"} · <span class="dn">${dd.toFixed(2)}R</span></b></div></div>
      ${rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>WIB</th><th>Sinyal</th><th>Entry / SL / TP2</th><th>Hasil</th></tr></thead><tbody>${R.slice(0, 300).map(({ r, x }) => `<tr data-t="${r.close_t}" data-tf="${esc(r.tf)}"><td>${wib(r.close_t, "full")}</td><td>${sigB(r.signal)} ${esc(r.tf)}</td><td>${fx(r.entry, d)}<div class="muted">SL ${fx(r.sl, d)} · TP2 ${fx(r.tp2, d)} · RR ${r.rr}</div></td><td>${x.st === "OPEN" ? '<span class="muted">OPEN</span>' : `<b class="${x.r > 0 ? "up" : x.r < 0 ? "dn" : ""}">${x.r > 0 ? "+" : ""}${x.r}R</b>`}${r.ambig ? " ⚠" : ""}<div class="muted">${esc(x.st === "BE" ? "TP1 → BE" : x.st)}</div></td></tr>`).join("")}</tbody></table></div>`
        : `<p class="muted">${J ? "Belum ada sinyal untuk filter ini." : "Riwayat belum tersedia (menunggu run engine)."}</p>`}
      <p class="muted">⚠ = SL & TP tersentuh di candle yang sama, dihitung terburuk. Ketuk baris → chart lompat ke sinyal.</p>`;
    $("hs-f").addEventListener("change", (e) => { G.histFilter = e.target.value; renderRiwayat(); });
    $("hs-m").addEventListener("change", (e) => { LS.set("res_mode", e.target.value); renderRiwayat(); });
    $("hs-csv").addEventListener("click", () => csvDl(`riwayat_${p.sym}_${f}.csv`, ["waktu_wib", "symbol", "signal", "tf", "entry", "sl", "tp1", "tp2", "rr", "status_full", "result_full_r", "status_be", "result_be_r", "tp1_hit", "ambigu", "mfe_r", "mae_r", "model", "sumber"],
      rows.slice().reverse().map((r) => [wib(r.close_t, "full"), r.symbol, r.signal, r.tf, r.entry, r.sl, r.tp1, r.tp2, r.rr, r.status, r.result_r, r.status_pm, r.result_pm_r, r.tp1_hit, r.ambig, r.mfe_r, r.mae_r, r.model, r.src])));
    el.querySelectorAll("tr[data-t]").forEach((tr) => tr.addEventListener("click", () => jumpTf(f === "entries" ? strat.setup : tr.dataset.tf, +tr.dataset.t)));
  }
  function renderStatus() {
    const el = $("tab-status"), st = G.st;
    const age = Math.round((Date.now() / 1000 - st.updated_ts) / 60), src = st.sources || {}, cr = src.crypto || {}, fxs = src.forex || {}, td = src.twelvedata || {}, run = st.run || {};
    let h = `<h3>Status sistem</h3>
      <div class="row"><span>Engine</span><span class="${age > 20 ? "dn" : "up"}">${age > 20 ? "🔴 terlambat" : "🟢 berjalan"} · ${age} mnt lalu</span></div>
      <div class="row"><span>Versi engine</span><span>${esc(st.engine_version || "-")} · mode ${esc(st.mode || "-")}</span></div>
      <div class="row"><span>Run terakhir</span><span>${esc(run.trigger || "-")} · ${run.duration_sec ?? "-"} dtk</span></div>
      <div class="row"><span>Binance engine (Spot)</span><span>${cr.ok ? "🟢" : "🔴"} ${esc((cr.host || "-").replace("https://", ""))}</span></div>
      <div class="row"><span>Binance Futures (terminal)</span><span>${WS.fut.open ? "🟢 market stream" : "◌ market stream"} · ${WS.futPub.open ? "🟢 depth" : "◌ depth"}</span></div>`;
    if ((fxs.symbols || []).length) h += `<div class="row"><span>RealMarketAPI</span><span>${fxs.market_closed ? "💤 pasar tutup" : fxs.ok ? "🟢" : "🔴"} · kuota ${fxs.req_month}/${fxs.quota}</span></div>`;
    if ((td.symbols || []).length) h += `<div class="row"><span>Twelve Data</span><span>${td.market_closed ? "💤 pasar tutup" : td.ok ? "🟢" : "🔴"} · ${td.used_today}/${td.daily_budget} kredit</span></div>`;
    h += `<div class="row"><span>AI di engine</span><span>tidak memanggil AI (by design)</span></div><div class="row"><span>AI Worker</span><span>${workerUrl() ? "tersambung – cek tab AI" : "belum disambungkan"}</span></div>`;
    const ca = (st.telegram || {}).canon_alerts;
    if (ca) h += `<div class="row"><span>Notifikasi SMC</span><span>${ca.enabled ? "aktif · " + esc((ca.tfs || []).join(",")) + " · run ini terkirim " + (ca.sent || 0) : "nonaktif"}</span></div>`;
    Object.entries(st.errors || {}).forEach(([k, v]) => (h += `<div class="note bad">${esc(k)}: ${esc(v)}</div>`));
    (st.warnings || []).forEach((w) => (h += `<div class="note warn">${esc(w)}</div>`));
    h += `<h4>Catatan sumber data</h4><div class="note">Candle crypto di chart mode <b>Futures</b> diambil langsung dari Binance USDⓈ-M Futures. Overlay SMC (FVG/OB/swing/range) dihitung engine dari candle <b>Spot</b>, sehingga level bisa berbeda tipis dari harga Futures (basis/premium).</div>
      <div class="btn-row"><a class="btn ghost" href="classic.html">Dashboard klasik</a><a class="btn ghost" href="footprint.html">Footprint</a></div>
      <p class="muted">Pintasan: ←/→ geser · +/− zoom · R replay · Spasi play · ,/. langkah replay · Esc keluar.</p>`;
    el.innerHTML = h;
  }

  // ============================================================ ENGINE STATE POLL
  function ageTick() {
    if (!G.st) return;
    const m = Math.round((Date.now() / 1000 - G.st.updated_ts) / 60), el = $("age-pill");
    el.className = "pill " + (m > 20 ? "bad" : "ok"); el.textContent = "Engine " + m + " mnt";
    el.title = "Data engine terakhir " + wib(G.st.updated_ts, "full") + " WIB";
  }
  let polling = false;
  async function poll(first) {
    if (polling) return; polling = true;
    try {
      let st;
      try { st = await getJSON("data/state.json"); }
      catch (e) {
        if (first) { $("panes").innerHTML = `<div class="pane"><div class="pane-msg">Data engine belum ada (state.json: ${esc(e.message)}). Jalankan workflow Market Engine dulu.</div></div>`; $("age-pill").textContent = "data engine tidak ada"; }
        return;
      }
      if (!st.pairs || !Object.keys(st.pairs).length) { $("age-pill").textContent = "belum ada pair"; return; }
      const changed = st.updated_ts !== G.lastTs;
      G.st = st; G.lastTs = st.updated_ts;
      if (first) {
        buildPanes(); renderLayoutSeg(); renderStrategySeg(); renderWatch(); syncMini(); setTab(G.tab);
        await Promise.all(G.panes.map((p) => loadPane(p)));
        onActiveChanged();
      } else if (changed) {
        G.prompts = {};
        for (const p of G.panes) {
          if (!pairOf(p.sym)) { p.sym = firstSym(); loadPane(p); continue; }
          try {
            const eng = await loadEngineChart(p.sym, p.tf);
            p.eng = eng;
            if (p.src === "engine" && !p.replay) { p.candles = eng.candles.slice(-CFG.MAX_BARS); reindex(p); }
          } catch (e) { /* biarkan overlay lama */ }
          markDirty(p);
        }
        G.extra = {}; renderWatch(); syncMini(); renderPanels();
      }
      Object.keys(st.pairs).forEach((s) => { if (!isCrypto(s)) checkAlerts(s, st.pairs[s].price); });
      ageTick();
    } finally { polling = false; }
  }

  // ============================================================ BOOT
  function boot() {
    const th = LS.get("theme", "dark"); document.documentElement.setAttribute("data-theme", th);
    readColors(); bindTop(); bindWatch();
    poll(true);
    setInterval(() => { if (!document.hidden) poll(false); }, CFG.POLL_MS);
    setInterval(ageTick, 30000);
    setInterval(() => { if (document.hidden) return; G.panes.forEach((p) => { if (!p.replay && p.candles.length) markDirty(p); }); }, 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(false); });
    // watchdog stream: bila tidak ada pesan 60 dtk, paksa reconnect
    setInterval(() => { [WS.fut, WS.futPub, WS.spot].forEach((s) => { if (s.ws && s.open && s.lastMsg && Date.now() - s.lastMsg > 60000) { try { s.ws.close(); } catch (e) { /* abaikan */ } } }); }, 20000);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
  window.__GT = G;   // debug di konsol
})();

