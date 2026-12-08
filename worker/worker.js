/**
 * Cloudflare Worker – penjawab command Telegram (gratis, tanpa kartu kredit).
 * Worker TIDAK memanggil RealMarketAPI / Binance; hanya membaca state.json & chart PNG di GitHub Pages.
 *
 * Variables and Secrets:
 *   TELEGRAM_BOT_TOKEN (Secret)  token BotFather
 *   WEBHOOK_SECRET     (Secret)  teks acak huruf/angka
 *   SETUP_KEY          (Secret)  teks acak untuk membuka /setup
 *   ALLOWED_USER_IDS   (Text)    ID Telegram yang boleh akses, pisahkan koma: 123456789,987654321
 *   DATA_URL           (Text)    URL GitHub Pages, mis. https://microteggg.github.io/alertcuan
 *
 * v19 – WATCHDOG ENGINE (Cron Trigger Cloudflare, gratis & jauh lebih tepat waktu dari cron GitHub):
 *   Tambahkan Cron Trigger tiap 5 menit (ekspresi lihat PANDUAN_v19.md) di Worker (Settings → Triggers → Cron Triggers), lalu isi:
 *   GH_TOKEN           (Secret)  Fine-grained PAT GitHub: repo ini saja, permission "Actions: Read and write"
 *   GH_REPO            (Text)    owner/repo, mis. microteggg/getergeter
 *   GH_WORKFLOW        (Text)    opsional, default engine.yml
 *   DISPATCH_AFTER_MIN (Text)    opsional, default 6 – picu engine bila data lebih tua dari N menit
 *   ALERT_CHAT_ID      (Text)    opsional, chat penerima peringatan engine mati (default: ID pertama ALLOWED_USER_IDS)
 *   Alur tiap 5 menit: baca umur state.json -> bila >= DISPATCH_AFTER_MIN dan tidak ada run yang sedang
 *   berjalan/antre -> workflow_dispatch engine.yml (workflow yang ter-disable otomatis di-enable dulu).
 *   Bila umur data >= 30 menit -> kirim peringatan Telegram (maks ±1x per jam).
 *
 * v25 – ANALISIS AI (TERKUNCI sampai AI_ENABLED = true). Variables and Secrets TAMBAHAN di Worker:
 *   AI_ENABLED         (Text)    false (bawaan). Ubah ke true untuk mengaktifkan, tanpa mengubah kode
 *   AI_ALLOWED_ORIGIN  (Text)    origin dashboard TANPA path, mis. https://microteggg.github.io
 *   GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY (Secret)  key AI gratis
 *   GEMINI_MODEL / GROQ_MODEL / OPENROUTER_MODEL (Text, opsional)  ganti model tanpa ubah kode
 *   (v26: rute AI tidak membaca state.json -> hemat CPU paket Free 10 ms)
 *   AI_MIN_INTERVAL_S (120) · AI_HOURLY_LIMIT (20) · AI_TIMEOUT_MS · AI_MAX_PROMPT_CHARS · AI_ORDER (opsional)
 *
 * v27 – PERINTAH AI DI TELEGRAM: /ai btcusdt (memakai kunci, batas, dan cache yang SAMA dengan dashboard).
 *   GEMINI_THINKING_BUDGET (Text, opsional, bawaan 512) – token "berpikir" Gemini 2.5. Dibatasi agar jawaban
 *   selesai < 25 detik (paket Free menghentikan request Worker ±30 detik).
 */
const TG = (env, m) => `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${m}`;
const TFS = ["M1", "M5", "M15", "H1", "H4", "D", "W"];
const base = (env) => (env.DATA_URL || "").replace(/\/+$/, "");

async function tg(env, method, body) {
  const r = await fetch(TG(env, method), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}
const reply = (env, chatId, text) =>
  tg(env, "sendMessage", { chat_id: chatId, text: String(text || "-").slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true });

async function loadState(env) {
  const r = await fetch(`${base(env)}/data/state.json?t=${Date.now()}`, { cf: { cacheTtl: 0 } });
  if (!r.ok) throw new Error("state.json HTTP " + r.status);
  return r.json();
}
function ageText(st) {
  const min = Math.round((Date.now() / 1000 - st.updated_ts) / 60);
  const late = min > 20;
  return `\n${late ? "🔴" : "🟢"} Umur data: ${min} menit${late ? " – engine terlambat, cek GitHub Actions" : ""}`;
}

async function handle(env, msg) {
  const chatId = msg.chat.id;
  const allowed = (env.ALLOWED_USER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(String(msg.from && msg.from.id))) {
    return reply(env, chatId, `⛔ Anda tidak memiliki akses ke bot ini.\nUser ID Anda: <code>${msg.from ? msg.from.id : "-"}</code>`);
  }
  const parts = msg.text.trim().split(/\s+/);
  const cmd = parts[0].split("@")[0].toLowerCase();
  const arg = (parts[1] || "").toUpperCase();
  // v27: /ai tidak membaca state.json (hemat CPU paket Free)
  if (cmd === "/ai") return tgAi(env, chatId, arg);
  let st;
  try { st = await loadState(env); } catch (e) { return reply(env, chatId, "⚠️ Data dashboard belum bisa dibaca: " + e.message); }
  const M = st.messages || {};
  const syms = st.symbols || Object.keys(st.pairs || {});

  if (cmd === "/start" || cmd === "/help") return reply(env, chatId, (M.help || "") + "\n\n🤖 <b>AI</b>\n/ai btcusdt – analisis AI dari fakta SMC canonical (pair lain: /ai xauusd, /ai eurusd, …)");
  if (cmd === "/status") return reply(env, chatId, M.status + ageText(st));
  if (cmd === "/price") return reply(env, chatId, M.price);
  if (cmd === "/signal") return reply(env, chatId, M.signal);
  if (cmd === "/lastupdate") return reply(env, chatId, M.lastupdate + ageText(st));
  if (cmd === "/riwayat" || cmd === "/history") return reply(env, chatId, M.riwayat || "Riwayat belum tersedia.");
  if (cmd === "/events" || cmd === "/kejadian") return reply(env, chatId, M.events || "Belum ada kejadian tercatat.");
  if (cmd === "/dashboard") return reply(env, chatId, `🌐 Dashboard: ${base(env)}/`);
  for (const s of syms) {
    const low = s.toLowerCase();
    if (cmd === "/" + low) return reply(env, chatId, M["pair_" + s] || "Data belum ada.");
    if (cmd === "/chart" + low) {
      const p = (st.pairs || {})[s] || {};
      let tf = TFS.includes(arg) ? arg : "H1";
      if (tf === "M1" && p.market !== "crypto") tf = "M5";
      const a = (p.tf || {})[tf] || {};
      const caption = `<b>${s} ${tf}</b> | Setup ${a.signal || "WAIT"} · Keputusan ${(p.overall || {}).signal || "WAIT"} | ${String(a.trend || "-").split(" (")[0]} | RSI ${a.rsi ?? "-"}\n` +
        `Update: ${new Date((st.updated_ts + 7 * 3600) * 1000).toISOString().slice(11, 16)} WIB\nTF lain: /chart${low} ${p.market === "crypto" ? "m1 · " : ""}m15 · h4 · d · w`;
      const res = await tg(env, "sendPhoto", { chat_id: chatId, photo: `${base(env)}/charts/${s}_${tf}.png?v=${st.updated_ts}`, caption, parse_mode: "HTML" });
      if (!res.ok) return reply(env, chatId, `⚠️ Chart ${s} ${tf} belum tersedia (${res.description || "error"}).`);
      return res;
    }
  }
  return reply(env, chatId, "Command tidak dikenal. Ketik /help");
}

async function setup(env, host) {
  const hook = await tg(env, "setWebhook", { url: `https://${host}/telegram`, secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message"], drop_pending_updates: true });
  let st = { symbols: ["XAUUSD", "BTCUSDT", "ETHUSDT", "BNBUSDT", "XRPUSDT", "SOLUSDT", "TRXUSDT", "DOGEUSDT", "ZECUSDT", "LINKUSDT", "ADAUSDT"] };
  try { st = await loadState(env); } catch (e) { /* default */ }
  const commands = [
    { command: "status", description: "Cek sistem hidup" },
    { command: "price", description: "Harga terakhir" },
    { command: "signal", description: "Sinyal BUY/SELL final" },
    { command: "events", description: "Riwayat FVG/OB valid" },
    { command: "ai", description: "Analisis AI: /ai btcusdt" },
  ];
  for (const s of st.symbols || []) {
    commands.push({ command: s.toLowerCase(), description: `Analisis ${s}` });
    commands.push({ command: "chart" + s.toLowerCase(), description: `Chart ${s} (tambah: m15/h4/d/w)` });
  }
  commands.push({ command: "lastupdate", description: "Data terakhir yang diambil" }, { command: "riwayat", description: "Statistik riwayat entry (backtest)" }, { command: "dashboard", description: "Link dashboard" }, { command: "help", description: "Daftar command" });
  return { webhook: hook, commands: await tg(env, "setMyCommands", { commands }) };
}

// ======================= v19: WATCHDOG ENGINE =======================
async function gh(env, path, method = "GET", body) {
  const r = await fetch(`https://api.github.com/repos/${env.GH_REPO}${path}`, {
    method,
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json",
      "user-agent": "market-engine-watchdog", "x-github-api-version": "2022-11-28", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let js = null; try { js = await r.json(); } catch (e) { js = null; }
  return { status: r.status, ok: r.ok, js };
}
async function watchdog(env) {
  const out = { age_min: null, dispatched: false, reason: "" };
  let st = null;
  try { st = await loadState(env); out.age_min = Math.round((Date.now() / 1000 - st.updated_ts) / 60); }
  catch (e) { out.reason = "state.json tidak terbaca: " + e.message; }
  const wf = env.GH_WORKFLOW || "engine.yml", need = Number(env.DISPATCH_AFTER_MIN || 6);
  if (env.GH_TOKEN && env.GH_REPO && (out.age_min === null || out.age_min >= need)) {
    const runs = await gh(env, `/actions/workflows/${wf}/runs?per_page=5`);
    const busy = runs.ok && (runs.js.workflow_runs || []).some((r) => ["queued", "in_progress", "waiting", "pending", "requested"].includes(r.status));
    if (busy) out.reason = "engine sedang berjalan/antre";
    else {
      let d = await gh(env, `/actions/workflows/${wf}/dispatches`, "POST", { ref: "main" });
      if (!d.ok) {                                               // workflow ter-disable (mis. 60 hari tanpa aktivitas)
        await gh(env, `/actions/workflows/${wf}/enable`, "PUT");
        d = await gh(env, `/actions/workflows/${wf}/dispatches`, "POST", { ref: "main" });
      }
      out.dispatched = d.ok;
      out.reason = d.ok ? `dipicu (data ${out.age_min ?? "?"} mnt)` : `dispatch gagal HTTP ${d.status} ${(d.js && d.js.message) || ""}`;
    }
  } else if (!env.GH_TOKEN || !env.GH_REPO) out.reason = "GH_TOKEN / GH_REPO belum diisi";
  else out.reason = "engine normal";
  // peringatan engine mati: umur >= 30 mnt, dikirim saat menit jam 0-4 (±1x per jam, tanpa storage)
  const chat = env.ALERT_CHAT_ID || (env.ALLOWED_USER_IDS || "").split(",")[0].trim();
  if (chat && env.TELEGRAM_BOT_TOKEN && out.age_min !== null && out.age_min >= 30 && new Date().getUTCMinutes() < 5) {
    await reply(env, chat, `🔴 <b>Engine terlambat</b>\nData dashboard terakhir ${out.age_min} menit lalu.\nWatchdog: ${out.reason}.\nCek GitHub → Actions → Market Engine.`);
  }
  return out;
}

// ======================= v25: ANALISIS AI (Gemini -> Groq -> OpenRouter) =======================
// TERKUNCI: tidak ada request AI sama sekali sampai Variable Worker AI_ENABLED = true.
// Rute baru (tidak bentrok dengan /telegram, /setup, /watchdog):
//   GET  /api/ai/status   -> {enabled, providers}
//   POST /api/ai/analyze  -> body {"symbol":"BTCUSDT"}; Worker mengambil prompt dari GitHub Pages
//                            (data/prompts/{SYMBOL}.md) sehingga pengunjung TIDAK bisa mengirim teks bebas.
// Batas pemakaian disimpan di memori isolate Worker (upaya terbaik, bukan jaminan mutlak).
const AI_DEFAULTS = {
  ORDER: "gemini,groq,openrouter", GEMINI_MODEL: "gemini-2.5-flash", GROQ_MODEL: "openai/gpt-oss-120b",
  OPENROUTER_MODEL: "openrouter/free", TIMEOUT_MS: 25000, MAX_PROMPT_CHARS: 150000, MAX_OUTPUT_TOKENS: 4000,
  MIN_INTERVAL_S: 120, HOURLY_LIMIT: 20,
};
const AI_SYSTEM =
  "Kamu analis SMC/ICT. Gunakan HANYA fakta pada pesan pengguna; jangan mengarang level, harga, atau data. " +
  "Ikuti format dan aturan di dalam pesan. Jawab dalam bahasa Indonesia. Ini analisis edukatif, bukan nasihat keuangan.";
const aiMem = { cache: new Map(), last: new Map(), hits: [] };
const aiNum = (env, k, d, zeroOk) => { const raw = env[k]; const n = raw === undefined || raw === "" ? NaN : Number(raw); return Number.isFinite(n) && (zeroOk ? n >= 0 : n > 0) ? n : d; };
const aiCfg = (env, k) => (env[k] && String(env[k]).trim()) || AI_DEFAULTS[k.replace(/^AI_/, "")];
const aiEnabled = (env) => String(env.AI_ENABLED || "false").trim().toLowerCase() === "true";
const aiKey = (env, p) => ({ gemini: env.GEMINI_API_KEY, groq: env.GROQ_API_KEY, openrouter: env.OPENROUTER_API_KEY })[p] || "";
const aiOrder = (env) => {
  const raw = String(aiCfg(env, "AI_ORDER")).toLowerCase().split(",").map((s) => s.trim());
  return raw.filter((p, i) => ["gemini", "groq", "openrouter"].includes(p) && raw.indexOf(p) === i);
};
function aiCors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = String(env.AI_ALLOWED_ORIGIN || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  const ok = allowed.length > 0 && allowed.includes(origin);
  return { ok, configured: allowed.length > 0,
    headers: { "Access-Control-Allow-Origin": ok ? origin : (allowed[0] || "*"), "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
               "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" } };
}
const aiJson = (obj, status, headers) => new Response(JSON.stringify(obj), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
async function aiFetch(url, init, ms) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...init, signal: ctl.signal }); } finally { clearTimeout(t); }
}
async function aiGemini(env, prompt, ms, maxTok) {
  const model = aiCfg(env, "GEMINI_MODEL");
  const r = await aiFetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: AI_SYSTEM }] }, contents: [{ role: "user", parts: [{ text: prompt }] }],
                           generationConfig: { temperature: 0.2, maxOutputTokens: maxTok,
                             ...(/2\.5/.test(model) ? { thinkingConfig: { thinkingBudget: aiNum(env, "GEMINI_THINKING_BUDGET", 512, true) } } : {}) } }) }, ms);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  const c0 = (j.candidates && j.candidates[0]) || {};
  const text = ((c0.content && c0.content.parts) || []).filter((x) => !x.thought).map((x) => x.text || "").join("").trim();
  return { text: text && c0.finishReason === "MAX_TOKENS" ? text + "\n\n[jawaban terpotong – batas token]" : text, model };
}
async function aiOpenAI(url, key, model, prompt, ms, maxTok, extra) {
  const r = await aiFetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...(extra || {}) },
    body: JSON.stringify({ model, temperature: 0.2, max_tokens: maxTok, messages: [{ role: "system", content: AI_SYSTEM }, { role: "user", content: prompt }] }) }, ms);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  return { text: String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "").trim(), model };
}
function aiCall(p, env, prompt, ms, maxTok) {
  if (p === "gemini") return aiGemini(env, prompt, ms, maxTok);
  if (p === "groq") return aiOpenAI("https://api.groq.com/openai/v1/chat/completions", env.GROQ_API_KEY, aiCfg(env, "GROQ_MODEL"), prompt, ms, maxTok);
  return aiOpenAI("https://openrouter.ai/api/v1/chat/completions", env.OPENROUTER_API_KEY, aiCfg(env, "OPENROUTER_MODEL"), prompt, ms, maxTok,
    { "HTTP-Referer": env.AI_SITE_URL || "https://github.io", "X-Title": "getergeter SMC" });
}
// Failover berurutan. Pesan error tidak pernah memuat API key.
async function aiAnalyze(env, prompt) {
  const ms = aiNum(env, "AI_TIMEOUT_MS", AI_DEFAULTS.TIMEOUT_MS), maxTok = aiNum(env, "AI_MAX_OUTPUT_TOKENS", AI_DEFAULTS.MAX_OUTPUT_TOKENS), tried = [];
  for (const p of aiOrder(env)) {
    if (!aiKey(env, p)) { tried.push({ provider: p, ok: false, error: "key belum diisi" }); continue; }
    try {
      const o = await aiCall(p, env, prompt, ms, maxTok);
      if (!o.text) throw new Error("jawaban kosong");
      tried.push({ provider: p, ok: true });
      return { ok: true, provider: p, model: o.model, text: o.text, tried };
    } catch (e) {
      tried.push({ provider: p, ok: false, error: e && e.name === "AbortError" ? "timeout" : String((e && e.message) || e).slice(0, 60) });
    }
  }
  return { ok: false, error: "Semua AI gagal atau belum dikonfigurasi. Gunakan tombol Salin Prompt.", tried };
}
async function aiRoute(request, env, url) {
  if (!url.pathname.startsWith("/api/ai/")) return null;
  const cors = aiCors(request, env);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors.headers });
  if (url.pathname === "/api/ai/status" && request.method === "GET")
    return aiJson({ ok: true, enabled: aiEnabled(env), providers: Object.fromEntries(aiOrder(env).map((p) => [p, !!aiKey(env, p)])) }, 200, cors.headers);
  if (url.pathname !== "/api/ai/analyze" || request.method !== "POST") return aiJson({ ok: false, error: "endpoint tidak ditemukan" }, 404, cors.headers);
  if (!aiEnabled(env)) return aiJson({ ok: false, locked: true, error: "Fitur AI masih dikunci (AI_ENABLED bukan true)." }, 403, cors.headers);
  if (!cors.configured) return aiJson({ ok: false, error: "AI_ALLOWED_ORIGIN belum diisi di Worker." }, 403, cors.headers);
  if (!cors.ok) return aiJson({ ok: false, error: "origin tidak diizinkan" }, 403, cors.headers);
  let body = {}; try { body = await request.json(); } catch (e) { /* kosong */ }
  const out = await aiRunSymbol(env, String((body && body.symbol) || ""));
  return aiJson(out.body, out.status, cors.headers);
}
// v27: inti analisis dipakai bersama oleh dashboard (/api/ai/analyze) dan Telegram (/ai SYMBOL).
async function aiRunSymbol(env, rawSym) {
  const sym = String(rawSym || "").toUpperCase();
  if (!/^[A-Z0-9]{3,20}$/.test(sym)) return { status: 400, body: { ok: false, error: "symbol tidak valid" } };
  // v26: TIDAK mem-parse state.json (±1 MB) agar muat batas CPU 10 ms paket Free; prompt diambil langsung.
  const now = Date.now();
  const pr = await fetch(`${base(env)}/data/prompts/${sym}.md?t=${Math.floor(now / 60000)}`).catch(() => null);
  if (!pr || !pr.ok) return { status: 404, body: { ok: false, error: `Prompt ${sym} belum siap / tidak ada di dashboard.` } };
  const prompt = (await pr.text()).trim(), maxChars = aiNum(env, "AI_MAX_PROMPT_CHARS", AI_DEFAULTS.MAX_PROMPT_CHARS);
  if (!prompt) return { status: 404, body: { ok: false, error: "prompt kosong" } };
  if (prompt.length > maxChars) return { status: 413, body: { ok: false, error: `Prompt terlalu panjang (${prompt.length} > ${maxChars} karakter).` } };
  const dig = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(prompt)));
  const ckey = sym + ":" + Array.from(dig.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join(""), hit = aiMem.cache.get(ckey);
  if (hit) return { status: 200, body: { ...hit, cached: true } };                          // prompt sama = jawaban sama, gratis
  const minMs = aiNum(env, "AI_MIN_INTERVAL_S", AI_DEFAULTS.MIN_INTERVAL_S, true) * 1000, lastT = aiMem.last.get(sym) || 0;
  if (now - lastT < minMs) return { status: 429, body: { ok: false, error: `Tunggu ${Math.ceil((minMs - (now - lastT)) / 1000)} detik sebelum analisis ${sym} berikutnya.` } };
  aiMem.hits = aiMem.hits.filter((t) => now - t < 3600000);
  const hourly = aiNum(env, "AI_HOURLY_LIMIT", AI_DEFAULTS.HOURLY_LIMIT);
  if (aiMem.hits.length >= hourly) return { status: 429, body: { ok: false, error: `Batas ${hourly} analisis AI per jam tercapai. Gunakan tombol Salin Prompt.` } };
  aiMem.last.set(sym, now); aiMem.hits.push(now);                                          // dihitung sebelum memanggil AI agar kuota terlindungi
  const res = await aiAnalyze(env, prompt);
  if (res.ok) { res.symbol = sym; res.ts = now; aiMem.cache.set(ckey, res); if (aiMem.cache.size > 24) aiMem.cache.delete(aiMem.cache.keys().next().value); }
  return { status: res.ok ? 200 : 502, body: res };
}

// ---- v27: kirim jawaban AI panjang ke Telegram (dipecah, markdown sederhana -> HTML) ----
const escHtml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function mdToTgHtml(chunk) {
  return chunk.split("\n").map((line) => {
    let l = escHtml(line);
    const h = l.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (h) return `<b>${h[1].replace(/\*\*/g, "")}</b>`;
    l = l.replace(/^(\s*)[*-]\s+/, "$1• ");
    l = l.replace(/\*\*([^*\n]+?)\*\*/g, "<b>$1</b>").replace(/`([^`\n]+?)`/g, "<code>$1</code>");
    return l;
  }).join("\n");
}
function splitText(text, max) {
  const out = []; let cur = "";
  for (const line of String(text).split("\n")) {
    if ((cur + "\n" + line).length > max && cur) { out.push(cur); cur = ""; }
    let l = line;
    while (l.length > max) { out.push(l.slice(0, max)); l = l.slice(max); }
    cur = cur ? cur + "\n" + l : l;
  }
  if (cur) out.push(cur);
  return out;
}
async function replyLong(env, chatId, text) {
  const parts = splitText(text, 3500);
  for (let i = 0; i < parts.length; i++) {
    const tag = parts.length > 1 ? `(${i + 1}/${parts.length})\n` : "";
    const r = await tg(env, "sendMessage", { chat_id: chatId, text: tag + mdToTgHtml(parts[i]), parse_mode: "HTML", disable_web_page_preview: true });
    if (!r.ok) await tg(env, "sendMessage", { chat_id: chatId, text: (tag + parts[i]).slice(0, 4096), disable_web_page_preview: true });
  }
}
async function tgAi(env, chatId, arg) {
  if (!arg) return reply(env, chatId, "Format: <code>/ai btcusdt</code> (nama pair sesuai dashboard, mis. /ai xauusd).");
  if (!aiEnabled(env)) return reply(env, chatId, "🔒 Fitur AI masih dikunci (Variable Worker AI_ENABLED bukan true).");
  await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => null);
  const out = await aiRunSymbol(env, arg);
  const b = out.body || {};
  if (!b.ok) {
    const tried = (b.tried || []).map((t) => `${t.provider}: ${t.ok ? "ok" : t.error}`).join(" · ");
    return reply(env, chatId, `⚠️ ${escHtml(b.error || "Analisis AI gagal.")}${tried ? "\n<i>" + escHtml(tried) + "</i>" : ""}`);
  }
  const ts = new Date(((b.ts || Date.now()) / 1000 + 7 * 3600) * 1000).toISOString().slice(11, 16);
  await replyLong(env, chatId, `🤖 Analisis AI ${String(arg).toUpperCase()} · ${b.provider}${b.cached ? " (cache)" : ""} · ${ts} WIB\n\n${b.text}\n\nAnalisis edukatif dari fakta engine, bukan nasihat keuangan.`);
}

const seenUpdates = new Set();

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(watchdog(env));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const aiRes = await aiRoute(request, env, url);          // v25: /api/ai/* (terkunci bila AI_ENABLED != true)
    if (aiRes) return aiRes;
    if (request.method === "GET" && url.pathname === "/watchdog") {             // tes manual: /watchdog?key=SETUP_KEY
      if (!env.SETUP_KEY || url.searchParams.get("key") !== env.SETUP_KEY) return new Response("forbidden", { status: 403 });
      return new Response(JSON.stringify(await watchdog(env), null, 2), { headers: { "content-type": "application/json" } });
    }
    if (request.method === "GET" && url.pathname === "/setup") {
      if (!env.SETUP_KEY || url.searchParams.get("key") !== env.SETUP_KEY) return new Response("forbidden", { status: 403 });
      return new Response(JSON.stringify(await setup(env, url.host), null, 2), { headers: { "content-type": "application/json" } });
    }
    if (request.method === "POST" && url.pathname === "/telegram") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });
      const update = await request.json().catch(() => ({}));
      const msg = update.message;
      // v27: Telegram bisa mengirim ulang update yang sama bila balasan lambat (mis. /ai) -> abaikan duplikat
      if (update.update_id != null) {
        if (seenUpdates.has(update.update_id)) return new Response("ok");
        seenUpdates.add(update.update_id); if (seenUpdates.size > 200) seenUpdates.delete(seenUpdates.values().next().value);
      }
      if (msg && typeof msg.text === "string" && msg.text.startsWith("/")) {
        try { await handle(env, msg); } catch (e) { /* jangan sampai Telegram mengulang terus */ }
      }
      return new Response("ok");
    }
    return new Response("Market bot worker aktif");
  },
};

