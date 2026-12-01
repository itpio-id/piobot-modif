# PioAssist publik lewat Cloudflare Tunnel

`https://pioassist.itpio.id` → Cloudflare → tunnel `pioassist` (container `pioassist-tunnel`) → `piobot-web:8765` di Docker PC ini.

- Tidak perlu buka port router atau IP publik. Bisa dibuka dari jaringan mana pun.
- Yang dibuka hanya web PioBot (`/`, `/acc`, `/blueprint`, `/api/*`, aset). Path lain dijawab 404 oleh Cloudflare (lihat `config.yml`).
- n8n, 9Router, Hermes, dan database tetap hanya `127.0.0.1`.
- PC dan Docker Desktop harus menyala. Kalau PC mati, `pioassist.itpio.id` mati; Vercel (`itpio.id`) tetap jadi cadangan.

## Setup sekali

1. **Tambah zona.** Dashboard Cloudflare → Add a domain → `itpio.id` → paket Free.
2. **Cek record DNS hasil impor** dengan snapshot `pio-bot-backups/vercel-2026-11-22/dns-itpio.id.txt`. Wajib ada:
   - `A itpio.id 216.198.79.1` (Vercel), proxy **DNS only** (awan abu-abu)
   - `MX` Zoho: `mx.zoho.com` 10, `mx2.zoho.com` 20, `mx3.zoho.com` 50
   - `TXT` SPF `v=spf1 include:zoho.com ~all`, `brevo-code:…`, `google-site-verification=…`
   - DKIM Zoho/Brevo (mis. `zmail._domainkey`, `mail._domainkey`): salin dari panel DNS idwebhost karena tidak selalu terbaca otomatis.
3. **Ganti nameserver** di panel domain idwebhost ke dua nameserver yang diberikan Cloudflare. Aktif dalam beberapa menit hingga 24 jam.
4. **Buat tunnel dan DNS:**

   ```powershell
   powershell -ExecutionPolicy Bypass -File cloudflare\setup-tunnel.ps1
   ```

   Kalau cloudflared terus menulis `Waiting for login...` padahal sudah klik Authorize, sertifikatnya terunduh lewat browser: pindahkan `Downloads\cert.pem` ke `cloudflare\cert.pem`, hentikan script, lalu jalankan lagi.

5. **Set alamat publik di web lokal.** Di `docker/.env.web` stack PioBot isi `APP_URL=https://pioassist.itpio.id`, lalu recreate `piobot-web`.
6. **Login Google Owner.** Google Cloud Console → OAuth client → Authorized redirect URIs → tambah `https://pioassist.itpio.id/api/auth/callback/google`.
7. **Nyalakan tunnel:**

   ```powershell
   docker compose -f cloudflare/docker-compose.yml up -d
   ```

## Cek

```powershell
docker logs --tail 20 pioassist-tunnel
```

Harus ada `Registered tunnel connection` (4 koneksi). Buka `https://pioassist.itpio.id/` dan pastikan `https://pioassist.itpio.id/docker/README.md` menjawab 404.

## File rahasia (gitignored)

| File | Isi |
|---|---|
| `cloudflare/cert.pem` | izin akun untuk mengelola tunnel dan DNS (hanya dipakai saat setup) |
| `cloudflare/pioassist.json` | kredensial tunnel; siapa pun yang memegangnya bisa menjalankan tunnel ini |

Simpan salinan keduanya di tempat backup. Kalau bocor: dashboard Cloudflare → Zero Trust → Networks → Tunnels → hapus `pioassist`, lalu jalankan setup lagi.

## Hostname uji pioassist-pc.itpio.id

`pioassist-pc.itpio.id` diarahkan ke tunnel yang sama untuk mencoba stack PC tanpa mengganggu `pioassist.itpio.id` (masih di Vercel). Login Google tidak jalan di hostname ini karena redirect URI Google hanya untuk `pioassist.itpio.id`; mode Tamu, PioChecker, dan Demo bisa dicoba.

## Cron pengingat (Cloudflare Worker)

`reminders-cron/` adalah Worker `piobot-reminders-cron` yang memanggil `GET /api/cron/reminders` tiap menit dengan `Authorization: Bearer <CRON_SECRET>`, pengganti cron-job.org.

```powershell
cd cloudflare/reminders-cron
npx wrangler@4 login
npx wrangler@4 deploy
npx wrangler@4 secret put CRON_SECRET
```

Nilai `CRON_SECRET` harus sama dengan `CRON_SECRET` di server yang melayani `TARGET_URL` (Vercel Production, atau `PIOBOT_CRON_SECRET` di `docker/.env` kalau pioassist dipindah ke PC). Setelah log Worker menunjukkan `reminders 200`, matikan job di cron-job.org. Pengingat aman dipanggil dua kali karena ada deduplication di `piobot_notification_log`.
