/* config.js – alamat Cloudflare Worker untuk fitur AI (dipakai index.html (terminal) & classic.html).
   CARA ISI (cukup sekali, dari GitHub Web):
     ganti tanda kutip kosong di WORKER_URL dengan alamat Worker Anda, contoh:
     var WORKER_URL = "https://alert-me.namaakun.workers.dev";
   (tanpa "/" di akhir). Bila dibiarkan kosong, alamat bisa diisi dari Terminal → tab AI
   (tersimpan di browser HP/PC itu saja). */
(function () {
  var WORKER_URL = "https://alert-me.ptegar11.workers.dev";
  var saved = "";
  try { saved = JSON.parse(localStorage.getItem("gt_worker_url") || '""') || ""; } catch (e) { saved = ""; }
  window.SMC_AI_CONFIG = { workerUrl: String(WORKER_URL || saved || "").trim().replace(/\/+$/, ""), fromFile: !!WORKER_URL };
})();
