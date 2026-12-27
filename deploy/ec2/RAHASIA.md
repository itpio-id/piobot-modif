# Daftar rahasia server PioBot

Semua rahasia yang dipakai stack server (`deploy/ec2`), apa yang dilindunginya, tempat membuat atau
merotasinya, apa yang rusak saat dirotasi, dan apa yang harus dinyalakan ulang. **File ini tidak berisi
nilai apa pun.** Nilai hanya ada di `deploy/ec2/.env` server (`chmod 600`), di volume Docker, di
password manager Owner, dan di arsip backup terenkripsi. Hasil audit keamanan: [AUDIT.md](AUDIT.md).

## Aturan umum

- Jangan menempel nilai di chat, issue, commit, URL, atau tangkapan layar. Repo ini **publik**.
- Nilai acak baru: `openssl rand -base64 32` (atau `openssl rand -hex 32` bila tempat tujuan tidak suka
  karakter `+ / =`). Simpan dulu di password manager, baru isi ke `.env`.
- Ubah `.env` lalu **`docker compose up -d <service>`** (container dibuat ulang dan membaca `.env` baru).
  `docker compose restart` **tidak** membaca ulang `.env`.
- `docker compose config`, `docker inspect`, dan `env` di dalam container mencetak semua nilai. Jangan
  menempel hasilnya ke mana pun.
- Backup mingguan berisi `.env`. Setelah rotasi, arsip lama masih memuat nilai lama; itu tidak apa-apa
  selama nilai lama sudah tidak berlaku.
- Setelah rotasi apa pun: `node deploy/ec2/cek-kesehatan.cjs https://pioassist.itpio.id --probe-host <IP>`
  dari laptop, lalu coba fitur yang terdampak (kolom "Yang rusak").

Singkatan service compose: `web` = `piobot-web`, `hermes` = `hermes-agent`.

## 1. Web PioBot (`.env` → service `piobot-web`)

| Rahasia | Melindungi | Dibuat / dirotasi di | Yang rusak saat dirotasi | Nyalakan ulang |
|---|---|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Akses penuh database Supabase dari API web (melewati RLS): akun, tiket, invoice, token Google, langganan push, pembatas login | Dashboard Supabase → Project Settings → API Keys → **Secret keys**: buat kunci baru, isi `.env`, lalu hapus kunci lama. Bila masih memakai kunci lama `service_role` (JWT), pindah ke secret key; rotasi JWT secret ikut mengganti kunci anon/publishable | Semua API web yang memakai database sampai `.env` diperbarui | `docker compose up -d piobot-web` |
| `PIOBOT_CRON_SECRET` (di web menjadi `CRON_SECRET`) | Endpoint jadwal `/api/cron/reminders` (Bearer). Tanpa nilai yang cocok endpoint menjawab 401 | Buat nilai acak baru. Isi di `.env` server **dan** `PIOBOT_CRON_SECRET` di `/opt/data/.env` volume Hermes (lihat bagian 3). Bila Cloudflare Worker / cron-job.org masih hidup: perbarui atau matikan (seharusnya sudah mati sejak peralihan) | Pengingat kalender berhenti (Hermes dapat 401) sampai kedua tempat sama | `docker compose up -d piobot-web`. Hermes membaca filenya tiap kali jalan, tidak perlu restart |
| `INTEGRATION_SECRET` | Kunci AES-GCM untuk cookie login (`pio_auth`), cookie Google/ClickUp, dan token Google yang disimpan di tabel `piobot_integrations` | Buat nilai acak baru | **Semua pengguna keluar** (Owner, PioChecker, pelanggan login ulang). Token Google tersimpan tidak terbaca: Owner menghubungkan ulang Google di Workspace, sampai itu pengingat kalender gagal | `docker compose up -d piobot-web` |
| `GOOGLE_CLIENT_SECRET` | Pertukaran kode OAuth Google (login Owner, Calendar, Drive) | Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client (client yang sama dengan `GOOGLE_CLIENT_ID`) → tambah secret baru, isi `.env`, lalu nonaktifkan/hapus secret lama | Login Google dan refresh token gagal selama `.env` belum diperbarui. Refresh token lama tetap berlaku dengan secret baru | `docker compose up -d piobot-web` |
| `CLICKUP_API_TOKEN` | Token pribadi ClickUp (`pk_…`) untuk tugas ClickUp di Workspace | ClickUp → Settings → Apps → API Token → Regenerate | Fitur ClickUp sampai `.env` diperbarui | `docker compose up -d piobot-web` |
| `CLICKUP_CLIENT_SECRET` | OAuth app ClickUp (hanya dipakai bila `CLICKUP_API_TOKEN` kosong) | ClickUp → Settings → Integrations → ClickUp API → app PioBot → regenerate secret | Menghubungkan ClickUp lewat OAuth | `docker compose up -d piobot-web` |
| `VAPID_PRIVATE_KEY` (+ `VAPID_PUBLIC_KEY`) | Tanda tangan notifikasi push ke perangkat Owner | `npx web-push generate-vapid-keys` (pasangan baru, ganti keduanya bersamaan) | **Semua langganan push lama mati.** Hapus isi tabel `piobot_push_subscriptions`, lalu Owner menyalakan notifikasi lagi di tiap perangkat. Rotasi hanya bila kunci bocor | `docker compose up -d piobot-web` |
| `FCM_SERVICE_ACCOUNT_B64` | Kunci akun layanan Firebase: mengirim notifikasi ke aplikasi Android PioBot (FCM) | Firebase Console → Project settings → Service accounts → Generate new private key; base64 satu baris, isi `.env`; lalu Google Cloud Console → IAM → Service accounts → hapus kunci lama | Notifikasi aplikasi berhenti sampai `.env` diperbarui (notifikasi browser tetap jalan). Token sesi HP tidak terpengaruh | `docker compose up -d piobot-web` |
| `KIE_API_KEY` | Model chat PioBot (Kie AI, satu-satunya model chat) dan isi otomatis PioSales | Dashboard kie.ai → API Keys: buat kunci baru, hapus lama | Chat PioBot dan riset/isi otomatis sampai `.env` diperbarui | `docker compose up -d piobot-web` |
| `PIOLEARN_DB_KEY` | Fungsi `piolearn_*` di database itpio.id: membaca dan menjawab pertanyaan Tanya Materi (tanpa nama/email member) | Buat nilai acak baru, isi `.env`, lalu simpan sha256-nya di Supabase itpio.id (cara di kepala `supabase/piolearn-chat.sql`, repo itpioid) | PioLearn berhenti menjawab sampai keduanya cocok; pertanyaan tetap masuk ke pengajar | `docker compose up -d piobot-web` |
| `APIFY_TOKEN`, `APIFY_API_TOKEN` | Pencarian Tokopedia/Shopee lewat Apify (scraper dimatikan di server, `SCRAPER_ENABLED=0`) | Apify Console → Settings → API & Integrations → buat token baru, hapus lama | Hanya fitur riset marketplace (saat ini mati di server) | `docker compose up -d piobot-web` |
| `BRIGHTDATA_API_TOKEN` | Pencarian Shopee lewat Bright Data (sama, mati di server) | Bright Data Control Panel → Account settings → API keys | Sama dengan Apify | `docker compose up -d piobot-web` |
| `NEXSCOPE_API_KEY` | Pencarian produk TikTok Shop (bila `NEXSCOPE_TIKTOK_ENABLED=true`) | Dashboard Nexscope → API keys | Pencarian TikTok Shop | `docker compose up -d piobot-web` |
| `SUPABASE_PUBLISHABLE_KEY` | **Bukan rahasia** (kunci publik, sudah ada di bundle PioSales dan riwayat git). Dipakai n8n untuk memanggil RPC `piobot_agent_*`, yang tetap menolak tanpa secret agen | Dashboard Supabase → API Keys → Publishable keys | Bila diganti: jalankan ulang `./n8n-workflows.sh` dan build ulang `piosales-app` | n8n di-restart oleh script |

Bukan rahasia (boleh terlihat, tetap jangan diubah sembarangan): `PUBLIC_HOST`, `TEST_HOST`, `APP_URL`,
`APP_IMAGE_TAG`, `SUPABASE_URL`, `OWNER_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_REDIRECT_URI`,
`CLICKUP_CLIENT_ID`, `CLICKUP_REDIRECT_URI`, `PIOBOT_STAFF_CLICKUP_LIST_IDS`, `VAPID_PUBLIC_KEY`,
`VAPID_SUBJECT`, `NEXSCOPE_TIKTOK_ENABLED`, `APP_GOOGLE_CLIENT_IDS`.

## 2. n8n, 9Router, dashboard Hermes (`.env`)

| Rahasia | Melindungi | Dibuat / dirotasi di | Yang rusak saat dirotasi | Nyalakan ulang |
|---|---|---|---|---|
| `N8N_ENCRYPTION_KEY` | Enkripsi semua credential n8n di volume `pioassist_n8n_data` (secret webhook, secret agen, kunci Hermes, kunci 9Router) | **Tidak dibuat baru** (spec W10): nilainya diambil dari file `config` volume n8n laptop. Rotasi = di dalam container n8n `n8n export:credentials --all --decrypted --output=/tmp/c.json`, ganti kunci di `.env`, `docker compose up -d n8n`, `n8n import:credentials --input=/tmp/c.json`, lalu **hapus** `/tmp/c.json`. File itu berisi semua credential tanpa enkripsi | Bila kunci di `.env` beda dengan yang dipakai volume: n8n menolak jalan atau credential tidak terbaca, Router Tiket dan PSPost berhenti | `docker compose up -d n8n` |
| `NINEROUTER_PASSWORD` | Password awal dashboard 9Router | Hanya dipakai saat volume 9Router masih kosong. Setelah itu ganti password **di dashboard 9Router** (lewat SSH tunnel, port 20128); mengubah `.env` tidak berpengaruh | Tidak ada (hanya login dashboard) | Tidak perlu |
| `HERMES_DASHBOARD_BASIC_AUTH_PASSWORD` | Dashboard Hermes (user `admin`, lewat SSH tunnel port 9119) | Nilai acak baru di `.env` | Login dashboard Hermes dengan password lama | `docker compose up -d hermes-agent` |

## 3. Rahasia di dalam volume (bukan di `.env` kit)

Ikut pindah bersama volume dari laptop dan ikut backup mingguan (volume dienkripsi di arsip).

| Rahasia | Tempat | Melindungi | Rotasi | Yang rusak / restart |
|---|---|---|---|---|
| `PIOBOT_N8N_WEBHOOK_SECRET` | `/opt/data/.env` Hermes **dan** credential n8n `pbWebhookSecret1` (Header Auth, header `x-piobot-webhook-secret`) | Webhook n8n `piobot-router` dan `piostudio-pspost`. Tanpa header yang benar n8n menjawab 403 | Nilai acak baru. Edit `/opt/data/.env` (`docker compose exec hermes-agent sh`, lalu editor) dan credential di editor n8n (SSH tunnel port 5678), dua-duanya dalam satu waktu | Router Tiket dan PSPost berhenti (403) bila beda. Tidak perlu restart |
| `PIOBOT_CRON_SECRET` | `/opt/data/.env` Hermes | Lihat bagian 1 (harus sama dengan `.env` server) | Lihat bagian 1 | Lihat bagian 1 |
| `API_SERVER_KEY` | `/opt/data/.env` Hermes **dan** credential n8n `pbHermesApiKey01` | API Hermes `hermes-agent:8642` (agen PioStudio dipanggil n8n) | Nilai acak baru di dua tempat | Tiket PSDraft/PSMedia/PSPost gagal bila beda. `docker compose up -d hermes-agent` |
| Secret agen n8n (laptop: `PIOBOT_AGENT_SECRET`) | Credential n8n `pbAgentSecret001` (header `x-piobot-agent-secret`) + **hash** SHA-256 di tabel Supabase `piobot_agent_secrets` (nama `n8n`) | RPC `piobot_agent_claim/report/create`. Kunci publishable saja tidak cukup; RPC menolak secret < 32 karakter atau yang hash-nya tidak cocok | Nilai acak baru (≥ 32 karakter, mis. `openssl rand -hex 32`). Hitung hash-nya tanpa masuk riwayat shell: `read -rs N; printf %s "$N" \| sha256sum; unset N` (tempel nilai, Enter). Di SQL Editor Supabase tempel **hash saja**: `update public.piobot_agent_secrets set secret_sha256 = '<hash>', updated_at = now() where name = 'n8n';` lalu perbarui credential n8n dengan nilainya | Router Tiket tidak bisa mengambil/melapor tiket sampai keduanya sama. Tidak perlu restart |
| Kunci API 9Router untuk n8n/Hermes | Dashboard 9Router (API keys) **dan** credential n8n `pb9RouterApiKey1` + konfigurasi model Hermes | Endpoint `9router:20128/v1` (jawaban CS tiket bantuan, model Hermes) | Buat kunci baru di dashboard 9Router, perbarui di n8n dan Hermes, hapus kunci lama | Tiket bantuan dan agen Hermes gagal bila beda. `docker compose up -d hermes-agent` |
| Kunci penyedia model di 9Router (Gemini dsb.) | Volume `pioassist_9router_data` | Akun penyedia model | Dashboard penyedia (mis. Google AI Studio → API keys), lalu tempel di dashboard 9Router | Model yang terkait sampai diperbarui. Tidak perlu restart |
| Token bot Telegram (bila gateway Telegram Hermes aktif) | `/opt/data/.env` / config Hermes | Bot Telegram Hermes | Telegram @BotFather → `/revoke` → token baru ke Hermes | Bot diam sampai diperbarui. `docker compose up -d hermes-agent`. Jangan jalankan server dan cadangan PC bersamaan (token bentrok) |
| Kunci TLS dan akun ACME Caddy | Volume `pioassist_caddy_data` | Sertifikat HTTPS `pioassist`/`uji` | Tidak dirotasi manual. Bila bocor: `docker compose down caddy`, hapus volume `pioassist_caddy_data`, `docker compose up -d caddy` (Caddy meminta sertifikat baru) | HTTPS sebentar tidak tersedia saat sertifikat baru diminta |

## 4. Backup (`.env` + host server)

| Rahasia | Melindungi | Dibuat / dirotasi di | Yang rusak saat dirotasi | Nyalakan ulang |
|---|---|---|---|---|
| `BACKUP_ENCRYPTION_KEY` | Enkripsi gpg AES-256 semua arsip di Google Drive (`terbaru/` dan `arsip/<tahun>-H1` atau `-H2`). Arsip berisi dump database, volume, dan `.env` (semua rahasia lain) | Nilai acak baru (spec W10: dibuat baru, simpan di password manager sebelum peralihan) | Arsip lama **tetap** memakai kunci lama. Simpan kunci lama di password manager selama arsip lama masih ada (arsip semester permanen). Restore arsip lama: `BACKUP_ENCRYPTION_KEY=<lama> restore.sh <arsip>` | Tidak perlu; backup berikutnya memakai kunci baru |
| `SUPABASE_DB_URL` | Koneksi pooler Supabase (mode session) untuk `pg_dump`. Berisi password database | Dashboard Supabase → Project Settings → Database → **Reset database password**, lalu salin connection string pooler mode session yang baru | Dump harian gagal (dan healthchecks memberi tahu) sampai `.env` diperbarui. API web tidak terpengaruh (memakai API key) | Tidak perlu (cron membaca `.env` tiap jalan) |
| `HEALTHCHECK_DB_URL`, `HEALTHCHECK_FULL_URL`, `HEALTHCHECK_REMINDERS_URL` | URL ping healthchecks.io. Siapa pun yang tahu URL bisa mengirim ping palsu (menyembunyikan backup yang gagal) | healthchecks.io → check → buat check baru (URL baru), isi `.env`, hapus check lama | Tidak ada; hanya pemantauan berpindah ke check baru | Tidak perlu |
| Konfigurasi rclone (`~/.config/rclone/rclone.conf` user `ubuntu`) | Token OAuth Google Drive (scope `drive.file`) untuk unggah/unduh backup. Token ini bisa menghapus file buatannya (spec R5) | Cabut: Akun Google → Keamanan → Akses pihak ketiga → rclone → hapus akses. Lalu `rclone config reconnect gdrive:` di server. File harus `chmod 600`, tidak ikut backup | Backup dan restore dari Drive gagal sampai login ulang | Tidak perlu |

## 5. Cadangan PC dan laptop (`docker/.env`, `docker/.env.web`)

Stack laptop/cadangan memakai nama yang sama untuk web (`docker/.env.web`) dan tambahan database lokal di
`docker/.env`: `POSTGRES_PASSWORD`, `PIOBOT_DB_AUTHENTICATOR_PASSWORD`, `PIOBOT_DB_JWT_SECRET`,
`PIOBOT_DB_SERVICE_KEY` (JWT `service_role` yang ditandatangani `PIOBOT_DB_JWT_SECRET`; ganti keduanya
bersamaan), `PIOBOT_AGENT_SECRET` (hash didaftarkan `docker/postgres/90-agent-secret.sh` hanya saat
database lokal dibuat pertama kali; setelah itu ubah dengan `update` seperti bagian 3), dan
`NINEROUTER_API_KEY`. Semua port stack laptop hanya `127.0.0.1`. Cadangan dibuka ke internet hanya lewat
Cloudflare Tunnel; token tunnel ada di `cloudflare/` (gitignored) dan dirotasi di dashboard Cloudflare →
Zero Trust → Networks → Tunnels.

## 6. Bekas Vercel dan penjadwal lama

Setelah peralihan: hapus project PioBot di Vercel **beserta Environment Variables-nya** (berisi salinan
kunci bagian 1), hapus Cloudflare Worker `reminders-cron` beserta secret `CRON_SECRET`-nya, dan hapus job
cron-job.org. Setelah ketiganya hilang, rotasi `PIOBOT_CRON_SECRET` sekali (salinannya pernah tersimpan di
tiga layanan itu). Jangan sentuh project website `www.itpio.id`.
