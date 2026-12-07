# Panduan Revisi SMC/ICT Canonical (khusus browser HP)

## Status revisi

Nama revisi: **v24-smc-canonical-ai-off**.

- Master asli tidak disentuh. Paket ini adalah salinan revisi terpisah.
- `engine/smc_prompt/` berisi salinan verbatim logika acuan: `structure_analyzer`, `quarterly_theory`, `trade_plan`, `setup_validator`, konfigurasi/model pendukung, serta dua template Jinja2.
- Integrasi dashboard hanya dilakukan di `engine/smc_dashboard.py`; file canonical tidak dimodifikasi.
- Mode default adalah `analysis`: dashboard menerbitkan fakta SMC/ICT dan prompt, **bukan BUY/SELL otomatis**.
- AI dikunci `DISABLED_BY_DESIGN`; tidak ada endpoint AI, request AI, atau pembacaan API key AI.
- Preset default mengikuti `smc-prompt-cli`: **intraday = D / H1 / M15**.

## Cara paling aman dari HP: repo revisi baru

Tujuannya agar repo master lama tetap utuh.

1. Di GitHub, buat repository baru, misalnya `getergeter-smc-revisi`.
2. Ekstrak paket installer di HP.
3. Di repo baru, pilih **Add file → Create new file**.
4. Isi nama file persis `.github/workflows/apply-revision.yml`.
5. Salin isi file `apply-revision.yml` dari paket installer, lalu **Commit changes**.
6. Pilih **Add file → Upload files**, unggah `smc-revision-payload.zip` ke root repo, lalu commit.
7. Buka tab **Actions → Terapkan Paket Revisi SMC → Run workflow**.
8. Tunggu sampai centang hijau. Workflow mengekstrak seluruh repo revisi, memverifikasi file penting, commit hasil, lalu menghapus payload/bootstrap.
9. Buka **Actions → Verifikasi SMC Canonical (tanpa API) → Run workflow**. Hasil yang benar: hijau, hash canonical OK, 16 test aktif OK, AI OFF.

> Jangan menjalankan langkah ini di repo master jika Anda ingin master tetap identik. Gunakan repo revisi baru.

## Konfigurasi GitHub setelah instalasi

Buka **Settings → Secrets and variables → Actions**.

### Secrets yang sudah dipakai dashboard lama

- `REALMARKET_API_KEY`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`

### Variables

- `ENGINE_ENABLED` = `true` setelah secrets siap.
- `DASHBOARD_URL` = URL GitHub Pages repo revisi.
- `CRYPTO_SYMBOLS` opsional; bila kosong, daftar default tetap dipakai.
- `SMC_PRESET` tidak perlu dibuat; workflow mengunci `intraday`.
- Jangan membuat secret AI. Revisi ini tidak membacanya.

### Aktifkan Pages

1. **Settings → Pages**.
2. Source: **GitHub Actions**.
3. Buka **Actions → Market Engine (5 menit) → Run workflow**.
4. Setelah hijau, buka URL Pages.

Cron/push otomatis hanya berjalan bila `ENGINE_ENABLED=true`. `workflow_dispatch` manual tetap bisa dijalankan untuk verifikasi.

## Path GitHub yang berubah/baru

### Integrasi dan konfigurasi

- `.github/workflows/engine.yml`
- `.github/workflows/verify-smc.yml`
- `requirements.txt`
- `engine/requirements.txt`
- `engine/config.py`
- `engine/main.py`
- `engine/smc_dashboard.py`

### Logika canonical, disalin verbatim

- `engine/smc_prompt/__init__.py`
- `engine/smc_prompt/config.py`
- `engine/smc_prompt/errors.py`
- `engine/smc_prompt/models.py`
- `engine/smc_prompt/structure_analyzer.py`
- `engine/smc_prompt/quarterly_theory.py`
- `engine/smc_prompt/trade_plan.py`
- `engine/smc_prompt/setup_validator.py`
- `engine/smc_prompt/template_renderer.py`
- `engine/smc_prompt/templates/prompt_template.j2`
- `engine/smc_prompt/templates/validate_setup_template.j2`
- `CANONICAL_SHA256SUMS.txt`

### Dashboard Pages

- `docs/app.js`
- `docs/index.html`
- `docs/style.css`

### Verifikasi offline

- `tests/__init__.py`
- `tests/test_smc_canonical_integration.py`
- `tests/fixtures_smc/htf_daily.csv`
- `tests/fixtures_smc/mtf_4h.csv`
- `tests/fixtures_smc/ltf_hourly.csv`

File lain dari dashboard lama tetap disertakan pada ZIP penuh.

## Cloudflare Worker

`worker/worker.js` **tidak diubah**, karena Worker hanya membaca `state.json`/chart dari Pages dan memicu `engine.yml`; logika analisis tetap berjalan di Python GitHub Actions.

Jika memakai repo revisi baru, di Cloudflare Dashboard → Worker → **Settings → Variables and Secrets** ubah:

- `DATA_URL` → URL GitHub Pages repo revisi.
- `GH_REPO` → `owner/getergeter-smc-revisi`.
- `GH_WORKFLOW` → `engine.yml` (boleh dibiarkan bila sudah begitu).
- `GH_TOKEN` → fine-grained PAT yang diberi akses ke repo revisi, permission **Actions: Read and write**.

Yang tidak perlu diubah: route, cron trigger, `TELEGRAM_BOT_TOKEN`, `WEBHOOK_SECRET`, `SETUP_KEY`, dan `ALLOWED_USER_IDS`, kecuali memang ingin mengganti bot/akses.

## Verifikasi dari HP

### 1. Verifikasi kode tanpa API

Actions → **Verifikasi SMC Canonical (tanpa API)** → Run workflow.

Periksa log:

- semua baris `engine/smc_prompt/...: OK`;
- `Ran 21 tests ... OK (skipped=5)`; lima test yang dilewati adalah Phase 1 Intel lama yang sengaja dinonaktifkan;
- `OK: AI disabled; mode analysis`.

### 2. Verifikasi engine GitHub

Actions → **Market Engine (5 menit)** → Run workflow.

Periksa langkah **Cek hasil build dashboard**:

- `state.json` dibuat;
- mode `analysis`;
- pair muncul;
- tidak ada error Python.

Jika XAUUSD gagal tetapi crypto berhasil, periksa `REALMARKET_API_KEY`. Jika semua crypto gagal, periksa akses ke host Binance dari GitHub runner.

### 3. Verifikasi GitHub Pages

Pada dashboard:

- badge keputusan harus **ANALYSIS**, bukan BUY/SELL;
- panel **SMC/ICT Canonical** menampilkan Structure Class, Market Regime, ATR, Range Box, EQH/EQL, FVG/OB/BPR;
- panel **AI Analysis · Nonaktif** harus menampilkan `DISABLED BY DESIGN`;
- bila data D/H1/M15 cukup, tombol **Unduh prompt ... (.md)** muncul;
- membuka prompt harus menunjukkan blok `[FAKTA]`, aturan `NO VALID SETUP`, dual-entry, dan Quarterly Theory.

### 4. Verifikasi Cloudflare

- Buka URL Worker `/health`; pastikan data Pages terbaca dan umur data wajar.
- Jalankan perintah Telegram `/status` dan `/price`.
- Pastikan tidak ada pesan BUY/SELL baru dari revisi ini.
- Tunggu satu cron; di GitHub Actions, watchdog seharusnya hanya memicu `engine.yml` bila data terlambat.

## Yang sudah diuji lokal

- Ekstraksi 46 file dashboard dan 95 file acuan.
- Hash 11 file canonical cocok dengan salinan sumber (`sha256sum -c`).
- Kompilasi Python seluruh `engine/` dan `tests/`.
- Sintaks JavaScript `docs/app.js` dengan `node --check`.
- Sintaks seluruh workflow YAML.
- **21 test selesai dengan status OK**: 16 aktif lulus dan 5 test Phase 1 Intel lama dilewati karena fitur lama itu dinonaktifkan; cakupan aktif meliputi final rules kompatibilitas, POI audit, integritas canonical, dual-entry, AI lock, dan render prompt offline.
- Smoke test penuh `Engine.analyze()` memakai fixture offline: mode `ANALYSIS`, AI `false`, prompt `.md` berhasil dibuat, dan hasil canonical masuk ke state dashboard.

## Yang belum diuji di layanan eksternal

- Belum dijalankan di repository GitHub Anda.
- Belum diuji dengan Secrets/Variables GitHub Anda.
- Belum dideploy ke GitHub Pages Anda.
- Belum diuji terhadap data live RealMarketAPI/Binance pada akun Anda.
- Belum diuji mengirim/membaca Telegram melalui Worker Anda.
- Belum diuji cron/watchdog pada Cloudflare Worker Anda.
- AI sengaja belum diuji karena fitur tidak diimplementasikan/diaktifkan.

## Biaya

Kode tidak memakai API AI. Analisis SMC dan render prompt berjalan lokal di GitHub Actions. GitHub Pages, GitHub Actions, Binance public endpoint, dan Cloudflare Worker dapat tetap Rp0 selama pemakaian berada dalam kuota paket gratis/kuota akun Anda. RealMarketAPI tetap mengikuti paket/key yang sudah Anda gunakan; revisi ini tidak menambah provider berbayar baru.
