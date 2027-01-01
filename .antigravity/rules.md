# Workspace Rules - Saya Baru Tau Studio

- Pertahankan skema `content_queue.json` dan palet di `config/palettes.json`.
- Setiap frame video wajib 1080x1920 (9:16), menjaga safe zone bawah bebas teks utama, dan menampilkan badge kategori sesuai warna.
- Jangan mengklaim posting sudah terkirim ke TikTok atau Instagram; hasil otomatisasi berhenti di folder `publish/staging/` dan `publish/captions/`, ditambah autopilot (`npm run inbox:auto`) yang hanya mengirim draft ke Inbox TikTok (scope `video.upload`, status item menjadi `sent_to_inbox`). Posting final selalu manual dari aplikasi TikTok.
- Prioritaskan dependency lokal/ringan tanpa server berbayar.
- Gaya penulisan: hindari tanda em-dash (`—`), pertahankan key `cta` kosong di JSON (CTA visual standar `Follow @suhu-dingin untuk info menarik lainnya` ditampilkan otomatis di slide ke-2 via `template.html`), dan kategori `musik` fokus ke fakta umum tokoh, band, atau festival (bukan teknis audio).
- Kategori `sastra` memakai format komedi 2 slide: Slide 1 (setup, default 3 detik, bisa diubah via `slide1_sec`) menampilkan `hook` (kalimat sederhana sehari-hari tanpa tanda kutip) dan `prefix` (`Versi Pujangga`); Slide 2 (punchline, dinamis 10-15 detik sesuai jumlah kata, bisa diubah via `slide2_sec`) menampilkan 3 variasi bahasa sastra dramatis. Keduanya digabung menjadi 1 file MP4 (hard cut tanpa transisi).
