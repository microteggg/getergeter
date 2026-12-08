/* ai-prompt.js v25 – panel "Prompt & Analisis AI" untuk dashboard getergeter.
   - Menggantikan tampilan panel #p-ai (yang dirender app.js) TANPA mengubah app.js.
   - Tombol "Salin Prompt": satu ketukan, tanpa unduh file. Prompt dibaca dari data/prompts/{PAIR}.md.
   - Tombol "Analisis AI": terkunci otomatis selama Worker AI_ENABLED belum true.
   Konfigurasi opsional (di index.html): window.SMC_AI_CONFIG = { workerUrl: "https://NAMA.AKUN.workers.dev" }  */
(function () {
  "use strict";
  if (window.__smcAiPromptLoaded) return;
  window.__smcAiPromptLoaded = true;
  var WORKER = String((window.SMC_AI_CONFIG || {}).workerUrl || "").replace(/\/+$/, "");
  var LINKS = [["Gemini", "https://gemini.google.com/app"], ["Copilot", "https://copilot.microsoft.com/"], ["ChatGPT", "https://chatgpt.com/"]];
  var promptCache = {}, results = {}, status = null, statusTs = 0, busy = false;

  function curSym() { var b = document.querySelector("#pair-tabs .tab.on"); return b ? b.getAttribute("data-v") : null; }
  function el(tag, props, text) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) { n.setAttribute(k, props[k]); });
    if (text != null) n.textContent = text;
    return n;
  }
  function getPrompt(sym, force) {
    var c = promptCache[sym];
    if (c && !force && Date.now() - c.ts < 45000) return Promise.resolve(c.text);
    return fetch("data/prompts/" + encodeURIComponent(sym) + ".md?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); })
      .then(function (t) { if (!t.trim()) throw new Error("prompt kosong"); promptCache[sym] = { text: t, ts: Date.now() }; return t; });
  }
  function legacyCopy(text, box) {
    box.value = text; box.focus(); box.select();
    try { box.setSelectionRange(0, text.length); } catch (e) { /* abaikan */ }
    var ok = false; try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    return ok;
  }
  // Urutan: ClipboardItem (menjaga izin ketuk di Safari) -> writeText -> execCommand -> kotak pilih-semua
  function copyPrompt(sym, box) {
    var c = navigator.clipboard;
    function viaText() {
      return getPrompt(sym).then(function (t) {
        if (c && c.writeText && window.isSecureContext) return c.writeText(t).then(function () { return true; }, function () { return legacyCopy(t, box); });
        return legacyCopy(t, box);
      });
    }
    if (c && c.write && window.ClipboardItem && window.isSecureContext) {
      var item = new window.ClipboardItem({ "text/plain": getPrompt(sym).then(function (t) { return new Blob([t], { type: "text/plain" }); }) });
      return c.write([item]).then(function () { return true; }, viaText);
    }
    return viaText();
  }
  function loadStatus(cb) {
    if (!WORKER) return;
    if (status && Date.now() - statusTs < 60000) return;
    fetch(WORKER + "/api/ai/status").then(function (r) { return r.json(); })
      .then(function (s) { status = s; statusTs = Date.now(); cb(); }).catch(function () { /* tetap terkunci */ });
  }

  function render() {
    var host = document.getElementById("p-ai"), sym = curSym();
    if (!host || !sym) return;
    var mark = host.firstElementChild;
    if (mark && mark.getAttribute("data-smc-ai") === sym) return;       // sudah milik kita (hindari loop observer)

    var root = el("div", { "data-smc-ai": sym });
    root.appendChild(el("h3", {}, "Prompt & Analisis AI · " + sym));
    var info = el("p", { "class": "muted" });
    root.appendChild(info);
    var msg = el("div", { role: "status", "aria-live": "polite", "class": "muted" });
    msg.style.minHeight = "1.3em";
    var row = el("div", { "class": "hist-bar" });
    var box = el("textarea", { readonly: "readonly", rows: "6", "aria-label": "Prompt " + sym });
    box.style.cssText = "width:100%;box-sizing:border-box;font:11px/1.4 ui-monospace,Menlo,monospace";
    box.placeholder = "Memuat prompt…";
    var det = el("details"); det.appendChild(el("summary", {}, "Pilih manual (jika salin otomatis diblokir browser)")); det.appendChild(box);
    var missing = false;
    var out = el("pre", { "class": "prompt-preview" });
    out.style.maxHeight = "none";

    function btn(label, fn) {
      var b = el("button", { type: "button", "class": "tbtn" }, label);
      b.style.minHeight = "40px"; b.addEventListener("click", fn); row.appendChild(b); return b;
    }
    function say(t) { msg.textContent = t; }
    function doCopy(after) {
      say("Menyalin…");
      copyPrompt(sym, box).then(function (ok) {
        if (ok) { say("Prompt " + sym + " tersalin."); if (after) after(); return; }
        getPrompt(sym).then(function (t) { box.value = t; det.open = true; box.focus(); box.select(); });
        say("Browser memblokir salin otomatis. Teks sudah terpilih semua: tahan lalu pilih Salin.");
      }, function (e) { say("Prompt " + sym + " belum tersedia (" + e.message + "). Tunggu run engine berikutnya."); });
    }

    btn("Salin Prompt", function () { doCopy(); });
    LINKS.forEach(function (l) { btn("Salin & buka " + l[0], function () { doCopy(function () { window.open(l[1], "_blank", "noopener"); }); }); });
    var aiBtn = btn("Analisis AI", function () {
      if (busy) return;
      if (!WORKER) { say("AI belum tersambung: isi WORKER_URL di docs/config.js."); return; }
      busy = true; aiBtn.disabled = true; say("Menganalisis " + sym + "… (bisa 10–30 detik)");
      fetch(WORKER + "/api/ai/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ symbol: sym }) })
        .then(function (r) { return r.json().catch(function () { return { ok: false, error: "respons bukan JSON" }; }); })
        .then(function (j) {
          if (j.ok) { results[sym] = j; show(); say("Selesai oleh " + j.provider + (j.model ? " (" + j.model + ")" : "") + (j.cached ? " · hasil tersimpan" : "") + "."); }
          else say(j.error || "Analisis AI gagal. Gunakan Salin Prompt.");
        })
        .catch(function () { say("Tidak bisa menghubungi Worker."); })
        .then(function () { busy = false; refreshBtn(); });
    });
    function refreshBtn() {
      var on = !!(WORKER && status && status.enabled);
      aiBtn.disabled = !on || busy || missing;
      aiBtn.title = !on ? "Terkunci sampai AI diaktifkan di Worker" : missing ? "Prompt pair ini belum siap" : "";
      info.textContent = !WORKER ? "AI belum disambungkan (workerUrl kosong). Salin Prompt tetap bisa dipakai."
        : !status ? "Memeriksa status AI…"
        : status.enabled ? "AI aktif. Jawaban AI bersifat edukatif, bukan nasihat keuangan."
        : "Analisis AI terkunci (belum diaktifkan di Worker). Salin Prompt tetap bisa dipakai.";
    }
    function show() {
      var r = results[sym];
      out.textContent = r ? r.text : "";
      out.style.display = r ? "" : "none";
    }
    root.appendChild(row); root.appendChild(msg); root.appendChild(det); root.appendChild(out);
    host.replaceChildren(root);
    refreshBtn(); show();
    loadStatus(refreshBtn);
    getPrompt(sym).then(function (t) { if (!box.value) box.value = t; }, function () { box.placeholder = "Prompt belum siap."; missing = true; refreshBtn(); say("Prompt " + sym + " belum siap (menunggu data D/H1/M15 cukup)."); });
  }

  var mo = new MutationObserver(function () { render(); });
  function start() {
    var host = document.getElementById("p-ai");
    if (!host) { setTimeout(start, 300); return; }
    mo.observe(host, { childList: true });
    render();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
