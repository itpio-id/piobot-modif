# Cadangan PioBot di PC (`cadangan.itpio.id`)

Dipakai **hanya** saat server utama (`pioassist.itpio.id`) bermasalah. Satu perintah mengambil backup terbaru
dari Google Drive, memulihkannya ke volume Docker PC, menjalankan versi aplikasi yang sama dengan server saat
backup dibuat, lalu membuka `https://cadangan.itpio.id` lewat Cloudflare Tunnel. Tidak menyala otomatis.

| File | Fungsi |
|---|---|
| `nyalakan-cadangan.ps1` | Nyalakan cadangan (lihat langkah di bawah) |
| `matikan-cadangan.ps1` | Matikan tunnel lalu stack cadangan |
| `siapkan-tunnel.ps1` | Setup sekali: tunnel `piobot-cadangan` + DNS `cadangan.itpio.id`, token ke clipboard |
| `compose.cadangan.yml`, `Caddyfile.cadangan`, `tunnel.yml` | Dipakai script, tidak dijalankan langsung |
| `cadangan-lib.ps1` | Fungsi bersama (memakai `deploy/laptop/common.ps1`) |

Tes: `node --test test/cadangan.test.cjs` (hanya Windows; Docker, rclone, dan Cloudflare diganti stub).

## Cara kerja

```
Drive PioBot-Backup/terbaru/piobot-full.tar.gz.gpg
  -> rclone ke folder kerja -> restore.sh (gpg, kunci dari password manager)
  -> volume piobot-cadangan_n8n_data, _9router_data, _hermes_data   (caddy tidak dipulihkan)
  -> commit di app-version.txt -> worktree git %LOCALAPPDATA%\PioBot-cadangan\app
  -> docker compose -p piobot-cadangan (docker-compose.yml server dari commit itu + compose.cadangan.yml)
pengunjung -> Cloudflare -> tunnel -> cloudflared -> Caddy :80 -> piobot-web
```

- **Menolak jalan** bila `https://pioassist.itpio.id/api/health` masih menjawab (HTTP 2xx): server dan cadangan
  tidak boleh hidup bersamaan (jadwal Hermes dobel, token bot Telegram bentrok). Juga menolak bila ada Hermes
  lain yang jalan di PC ini (mis. stack lama `docker/`).
- **Versi sama dengan backup:** commit dan image n8n/9Router/Hermes/Caddy dicek setelah stack jalan. Web dibangun
  ulang dari commit itu (tag `piobot-web:cadangan-<commit>`).
- **Data:** database tetap Supabase cloud yang sama dengan server, jadi tiket, kalender, dan akun tidak perlu
  dipulihkan. Volume n8n, 9Router, Hermes diambil dari backup mingguan (paling lama ±7 hari).
- **Rahasia:** kunci enkripsi backup dan token tunnel diketik tersembunyi (atau `-EnvFile` di luar repo).
  Hasil dekripsi hanya ada di folder kerja sementara yang dihapus sesudahnya, juga bila gagal; dump database dan
  `.env` server asli tidak disimpan. `.env` cadangan (berisi rahasia aplikasi) ada di
  `%LOCALAPPDATA%\PioBot-cadangan\cadangan.env` selama cadangan hidup dan dihapus oleh `matikan-cadangan.ps1`.
- **Tidak ada port terbuka** di PC. Semua container `restart: "no"`, jadi cadangan tidak hidup lagi sendiri
  setelah PC restart.
- Login dan PWA di `cadangan.itpio.id` **terpisah** dari `pioassist` (pengguna login ulang dan memasang PWA
  cadangan bila perlu). Itu diterima (spec Q19).

## Persiapan sekali (sebelum latihan R1)

1. Prasyarat PC: Docker Desktop, Git for Windows, Node.js, rclone (`winget install Rclone.Rclone`), repo ini.
2. **rclone:** `rclone config` -> remote `gdrive`, akun Google yang sama dengan server, client bawaan rclone.
   Cek: `rclone lsf gdrive:PioBot-Backup/terbaru` harus menampilkan `piobot-full.tar.gz.gpg`. Bila kosong
   (izin `drive.file` hanya melihat file buatan client yang sama), buat ulang remote dengan scope `drive.readonly`.
3. **Tunnel:** dari folder repo

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\cadangan\siapkan-tunnel.ps1
   ```

   Membuat tunnel `piobot-cadangan` dan record DNS `cadangan.itpio.id` saja (record lain, termasuk
   `www.itpio.id` dan email, tidak disentuh). Token masuk clipboard tanpa tampil: simpan di password manager
   sebagai `PioBot CADANGAN_TUNNEL_TOKEN`, tekan Enter, clipboard dikosongkan.
4. **Redirect login:** Google Cloud Console -> OAuth client -> tambah
   `https://cadangan.itpio.id/api/auth/callback/google`. ClickUp: tambah redirect yang sama polanya dengan
   `CLICKUP_REDIRECT_URI` server, dengan host `cadangan.itpio.id`. (Script mengganti host `pioassist` di `.env`
   cadangan secara otomatis.)
5. Pastikan `PioBot BACKUP_ENCRYPTION_KEY` ada di password manager.

## Menyalakan cadangan

1. Pastikan server utama benar-benar mati atau stack-nya dihentikan (`docker compose stop` di server).
2. Dari folder repo di PC:

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\cadangan\nyalakan-cadangan.ps1
   ```

   Tempel kunci enkripsi backup dan token tunnel saat diminta (tidak tampil). Pembangunan image web dan unduhan
   image butuh beberapa menit. Hasil akhir harus `Cadangan HIDUP` dan cek kesehatan `SEMUA LULUS`.

   Opsi: `-TimpaVolume` (cadangan pernah dinyalakan: isi volume cadangan diganti backup terbaru),
   `-Arsip <file.tar.gz.gpg>` (pakai arsip lokal, tanpa Drive), `-EnvFile <file di luar repo>` berisi
   `BACKUP_ENCRYPTION_KEY=` dan `CADANGAN_TUNNEL_TOKEN=`, `-Paksa` (lihat di bawah).
   Kode keluar: 0 sehat, 1 gagal, 3 ditolak.

3. **Bila ditolak karena server masih menjawab** padahal server bermasalah (mis. web hidup tapi Hermes macet):
   hentikan dulu stack server (`docker compose stop`), lalu jalankan lagi. Hanya bila server tidak bisa
   dihentikan sama sekali, pakai `-Paksa` dan ketik persis `SERVER SUDAH SAYA MATIKAN`; risikonya jadwal jalan dua
   kali dan bot Telegram bentrok.

## Setelah cadangan hidup (Owner)

- Kabari pengguna: buka `https://cadangan.itpio.id`, login ulang; PWA lama (`pioassist`) tidak dipakai dulu.
- Pemantauan healthchecks.io untuk `pioassist` akan tetap merah/berbunyi selama server mati: itu wajar.
- Cadangan **tidak membuat backup**. Data aplikasi aman di Supabase; perubahan di n8n/Hermes selama cadangan hidup
  (riwayat eksekusi, memori Hermes, workflow yang diubah) hanya ada di volume PC.
- Bila gagal: `docker compose -p piobot-cadangan ps` dan `docker logs piobot-cadangan-cloudflared-1`.

## Kembali ke server utama

1. **Matikan cadangan dulu** (jangan sampai keduanya hidup):

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\cadangan\matikan-cadangan.ps1
   ```

   Tunnel berhenti lebih dulu, lalu web, n8n, 9Router, Hermes, Caddy. Container dan network dihapus; volume
   cadangan disimpan untuk diperiksa.
2. Nyalakan server (`docker compose up -d` di server, atau pulihkan ke VPS baru dari backup Drive dengan
   `deploy/ec2/backup/restore.sh`), lalu `node deploy/ec2/cek-kesehatan.cjs https://pioassist.itpio.id`.
3. Bila workflow n8n diubah selama cadangan hidup, ulangi perubahan itu di server (tidak disalin otomatis).
4. Kabari pengguna kembali ke `https://pioassist.itpio.id`.
5. Bila volume cadangan tidak dibutuhkan lagi:
   `docker volume rm piobot-cadangan_n8n_data piobot-cadangan_9router_data piobot-cadangan_hermes_data piobot-cadangan_caddy_data piobot-cadangan_caddy_config`.
