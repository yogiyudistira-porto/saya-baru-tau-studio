# Saya Baru Tau Studio

Pipeline lokal untuk memproduksi konten video pendek vertikal (9:16, 1080x1920) seri **"Saya Baru Tau"** untuk TikTok dan Instagram Reels. Semua proses berjalan di komputer sendiri tanpa server berbayar.

```
content_queue.json ──► caption (.txt) ──► render PNG + MP4 ──► rencana jadwal ──► draft TikTok (Inbox)
```

Hasil otomatisasi berhenti di `publish/staging/` (video) dan `publish/captions/` (teks), plus autopilot yang mengirim **draft** ke Inbox TikTok tiap 4 jam. Posting final tetap manual dari aplikasi TikTok / Instagram.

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
| `npm run queue:generate` | Generate 6 konten baru (`-02`, `-03`, ...) otomatis via Gemini API |
| `npm run render:staging` | Render PNG + MP4 + caption ke `publish/staging/` |
| `npm run schedule:build` | Buat `publish/schedule_plan.json` dan `.txt` |
| `npm run tiktok:auth` | Login OAuth TikTok, simpan token ke `config/tiktok-token.json` |
| `npm run tiktok:refresh` | Perbarui access token secara manual |
| `npm run tiktok:upload -- <file.mp4>` | Upload 1 video sebagai draft ke Inbox TikTok |
| `npm run inbox:auto` | **Autopilot**: kirim 1 draft ke Inbox TikTok tiap 4 jam (lihat bawah) |
| `npm run sync` | Tarik update terbaru dari GitHub (`git pull --rebase --autostash`) |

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

Item dengan `status: "published"` atau `"sent_to_inbox"` tidak dijadwalkan ulang.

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

### Audio otomatis

Setiap MP4 selalu diberi track audio AAC agar lebih lancar dimuat di editor TikTok:
- Taruh file musik latar bebas royalti di `assets/audio/default.mp3` (atau per kategori, misal `assets/audio/sastra.mp3`, mendukung `.mp3`/`.m4a`/`.wav`). FFmpeg otomatis memakainya dengan volume pelan dan *fade-out* 1 detik.
- Jika `assets/audio/` masih kosong, FFmpeg otomatis mengisi *silent audio track* (hening), sehingga Anda tetap bebas memilih musik trending di aplikasi TikTok.

## Upload ke TikTok

1. Daftarkan redirect URI `http://localhost:3000/callback` di TikTok Developer Portal (sesuaikan dengan `TIKTOK_REDIRECT_URI` di `.env`).
2. Jalankan `npm run tiktok:auth`, buka URL yang tampil, lalu login dengan akun Sandbox.
3. Upload: `npm run tiktok:upload -- publish/staging/fa-01.mp4`.
4. Buka aplikasi TikTok → Inbox → notifikasi sistem untuk melanjutkan draft.

Access token berlaku sekitar 24 jam dan **diperbarui otomatis** saat upload memakai refresh token (berlaku sekitar 1 tahun). Jalankan `tiktok:auth` lagi hanya jika refresh token sudah kedaluwarsa.

> Catatan: upload memakai satu chunk, cukup untuk video pendek (batas TikTok 64 MB per chunk).

## Autopilot: draft ke Inbox tiap 4 jam

```powershell
npm run render:staging   # pastikan MP4 sudah ada
npm run inbox:auto       # biarkan jendela terminal terbuka
```

Cara kerja:
1. Mengambil item pertama di `content_queue.json` yang berstatus `draft` dan sudah punya `publish/staging/<id>.mp4`.
2. Mengirimnya ke Inbox TikTok, lalu mengubah status item menjadi `sent_to_inbox` dan mencatatnya di `publish/inbox_log.json`.
3. Menunggu 4 jam, hanya di jam aktif 07:00-23:00, lalu mengulang. Kiriman yang jatuh di luar jam aktif digeser ke 07:00 esok hari, sehingga polanya menjadi 07, 11, 15, 19, 23 (maksimal 5 per hari).
4. Posting final tetap manual dari aplikasi TikTok di HP.

| Opsi | Default | Keterangan |
|---|---|---|
| `--interval-hours=<n>` | `4` | Jarak antar kiriman |
| `--active-start=<jam>` / `--active-end=<jam>` | `7` / `23` | Jam aktif |
| `--once` | - | Kirim 1 video jika sudah waktunya, lalu keluar (dipakai GitHub Actions / Task Scheduler) |
| `--render-if-missing` | - | Render MP4 otomatis jika belum ada di `publish/staging/` |
| `--force` | - | Abaikan jeda 4 jam dan jam aktif |
| `--dry-run` | - | Simulasi tanpa upload dan tanpa mengubah file |

- Jeda dihitung dari kiriman terakhir di `inbox_log.json`, jadi program aman dimatikan lalu dijalankan ulang (tidak mengirim dobel).
- Jika gagal (misal internet putus), dicoba lagi 15 menit kemudian. Jika semua video sudah terkirim, program menunggu sampai ada MP4 baru.
- Laptop harus menyala dan tidak sleep pada jam kirim.
- Batas TikTok: maksimal **5 draft menunggu** di Inbox dalam 24 jam. Posting atau hapus draft di HP secara rutin.
- Untuk mengirim ulang sebuah item, kembalikan `status`-nya ke `draft` dan hapus entrinya di `inbox_log.json`.

### Jalan otomatis di GitHub Actions (tanpa laptop menyala)

Workflow [`.github/workflows/tiktok-inbox.yml`](.github/workflows/tiktok-inbox.yml) berjalan otomatis setiap 4 jam di jam aktif WIB (`07:17, 11:17, 15:17, 19:17, 23:17`), me-render 1 video berikutnya di server GitHub, mengirimnya sebagai draft ke Inbox TikTok, lalu meng-commit status terbaru ke repo.

**Setup sekali saja di GitHub (`Settings → Secrets and variables → Actions → New repository secret`):**

| Secret | Isi |
|---|---|
| `TIKTOK_CLIENT_KEY` | Nilai `TIKTOK_CLIENT_KEY` dari `.env` |
| `TIKTOK_CLIENT_SECRET` | Nilai `TIKTOK_CLIENT_SECRET` dari `.env` |
| `TIKTOK_TOKEN_JSON` | Seluruh isi file `config/tiktok-token.json` |
| `GH_SECRETS_PAT` | *(Disarankan)* Fine-grained PAT dengan izin **Secrets: Read and write** di repo ini agar token baru hasil refresh otomatis tersimpan kembali |
| `GEMINI_API_KEY` | *(Opsional)* API key gratis dari [aistudio.google.com/apikey](https://aistudio.google.com/apikey) agar sistem otomatis membuat 6 konten baru (`-02`, `-03`, ...) setiap kali antrean habis |

Aktifkan juga **Settings → Actions → General → Workflow permissions → Read and write permissions** (jika belum aktif), lalu uji manual lewat tab **Actions → TikTok Inbox Autopilot → Run workflow** (centang `dry_run` dulu untuk simulasi).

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
  inbox_log.json riwayat kiriman autopilot
  inbox-auto.mjs autopilot draft tiap 4 jam
  tiktok-upload.mjs
```

## Keamanan

`.env` dan `config/tiktok-token.json` berisi kredensial dan **tidak boleh di-commit** (sudah ada di `.gitignore`). Jika repository dipublikasikan, gunakan repository private atau pastikan kedua file tersebut tidak pernah ikut ter-push.
