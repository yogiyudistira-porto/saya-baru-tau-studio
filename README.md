# Saya Baru Tau Studio

Pipeline lokal untuk memproduksi konten video pendek vertikal (9:16, 1080x1920) seri **"Saya Baru Tau"** untuk TikTok dan Instagram Reels. Semua proses berjalan di komputer sendiri tanpa server berbayar.

```
content_queue.json ──► caption (.txt) ──► render PNG + MP4 ──► rencana jadwal ──► draft TikTok (Inbox)
```

Hasil otomatisasi berhenti di `publish/staging/` (video) dan `publish/captions/` (teks). Posting final tetap dijadwalkan manual di TikTok Studio / Instagram.

## Kebutuhan

| Kebutuhan | Keterangan |
|---|---|
| Node.js 18+ | Memakai `fetch` bawaan |
| Microsoft Edge atau Google Chrome | Dipakai Playwright untuk screenshot template (tanpa unduh Chromium) |
| FFmpeg | Untuk membuat MP4. Windows: `winget install Gyan.FFmpeg`. Tanpa FFmpeg hanya PNG yang dihasilkan |
| Akun TikTok Developer | Hanya jika ingin upload draft otomatis (app Sandbox dengan scope `video.upload`) |

## Setup

```powershell
npm install
Copy-Item .env.example .env   # lalu isi TIKTOK_CLIENT_KEY dan TIKTOK_CLIENT_SECRET
```

## Perintah

| Perintah | Fungsi |
|---|---|
| `npm run queue:build` | Validasi `content_queue.json` lalu tulis caption ke `publish/captions/` |
| `npm run render:staging` | Render PNG + MP4 + caption ke `publish/staging/` |
| `npm run schedule:build` | Buat `publish/schedule_plan.json` dan `.txt` |
| `npm run tiktok:auth` | Login OAuth TikTok, simpan token ke `config/tiktok-token.json` |
| `npm run tiktok:refresh` | Perbarui access token secara manual |
| `npm run tiktok:upload -- <file.mp4>` | Upload video sebagai draft ke Inbox TikTok |

Opsi tambahan diberikan setelah `--`, contoh: `npm run render:staging -- --id=fa-01 --format=mp4`.

### Opsi `render:staging`

| Opsi | Default | Keterangan |
|---|---|---|
| `--format=png\|mp4\|both` | `both` | `mp4` menghapus PNG perantara setelah encode |
| `--category=<kategori>` | semua | Filter per kategori |
| `--id=<id>` | semua | Render satu item saja |
| `--limit=<n>` | semua | Batasi jumlah item |
| `--captions-only` | - | Hanya tulis caption, tanpa render |

### Opsi `schedule:build`

| Opsi | Default | Keterangan |
|---|---|---|
| `--interval-hours=<n>` | `4` | Jarak antar posting (boleh desimal) |
| `--active-start=<jam>` | `7` | Awal jam aktif (0-23) |
| `--active-end=<jam>` | `23` | Akhir jam aktif (0-23) |
| `--allow-night` | - | Abaikan jam aktif |
| `--limit=<n>` | semua | Batasi jumlah slot |
| `--start="YYYY-MM-DD HH:mm"` | sekarang (dibulatkan 5 menit) | Waktu slot pertama |

Item dengan `status: "published"` tidak dijadwalkan ulang.

## Format `data/content_queue.json`

Berupa array item:

```json
{
  "id": "fa-01",
  "category": "fashion",
  "platforms": ["tiktok", "instagram_reels"],
  "prefix": "Saya baru tau",
  "hook": "kantung kecil di saku jeans awalnya untuk jam saku.",
  "points": ["Poin 1", "Poin 2", "Poin 3"],
  "cta": "",
  "hashtags": ["#sayabarutau", "#fashion"],
  "status": "draft"
}
```

- `category` wajib ada di `config/palettes.json`: `sejarah-budaya`, `musik`, `fashion`, `umum`, `filsafat`, `sastra`.
- `cta` selalu dikosongkan (konten tanpa CTA).
- Field opsional durasi (detik): `intro_sec`, `duration_sec` (kategori fakta), `slide1_sec`, `slide2_sec` (sastra).

### Format video

| Kategori | Struktur | Durasi default |
|---|---|---|
| 5 kategori fakta | Slide intro "Saya baru tau" → crossfade 0,4 dtk → slide hook + 3 poin | Intro 2,2 dtk + konten 11-16 dtk (sesuai jumlah kata) |
| `sastra` | Slide 1: `hook` + `prefix` ("Versi Pujangga") → hard cut → Slide 2: 3 variasi bahasa pujangga | 3 dtk + 10-15 dtk |

Aturan gaya konten lengkap ada di [`.antigravity/rules.md`](.antigravity/rules.md).

## Upload ke TikTok

1. Daftarkan redirect URI `http://localhost:3000/callback` di TikTok Developer Portal (sesuaikan dengan `TIKTOK_REDIRECT_URI` di `.env`).
2. Jalankan `npm run tiktok:auth`, buka URL yang tampil, lalu login dengan akun Sandbox.
3. Upload: `npm run tiktok:upload -- publish/staging/fa-01.mp4`.
4. Buka aplikasi TikTok → Inbox → notifikasi sistem untuk melanjutkan draft.

Access token berlaku sekitar 24 jam dan **diperbarui otomatis** saat upload memakai refresh token (berlaku sekitar 1 tahun). Jalankan `tiktok:auth` lagi hanya jika refresh token sudah kedaluwarsa.

> Catatan: upload memakai satu chunk, cukup untuk video pendek (batas TikTok 64 MB per chunk).

## Struktur folder

```
config/          palettes.json (warna kategori), tiktok-token.json (diabaikan git)
data/            content_queue.json (antrean konten)
lib/             tiktok.mjs (env, token, refresh otomatis)
renderer/        template.html + render_queue.mjs
scripts/         build_captions, build_schedule, tiktok-auth, tiktok-refresh
publish/
  captions/      caption siap tempel
  staging/       hasil render PNG/MP4 (diabaikan git)
  tiktok-upload.mjs
```

## Keamanan

`.env` dan `config/tiktok-token.json` berisi kredensial dan **tidak boleh di-commit** (sudah ada di `.gitignore`). Jika repository dipublikasikan, gunakan repository private atau pastikan kedua file tersebut tidak pernah ikut ter-push.
