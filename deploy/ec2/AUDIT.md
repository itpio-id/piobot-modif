# Audit keamanan sebelum server dibuka ke internet (tiket 13)

Tanggal: 1 Desember 2026. Cakupan: stack `deploy/ec2` (web PioBot, n8n, 9Router, Hermes, Caddy), repo
publik `itpio-id/piobot-modif` (semua branch, tag, dan riwayatnya), log container, dan daftar rahasia.
Daftar rahasia dan cara rotasinya: [RAHASIA.md](RAHASIA.md). Bukti otomatis: `test/security-audit.test.cjs`
(jalan tanpa Docker: `node --test $(ls test/*.test.cjs)`).

## Ringkasan

| Area | Hasil |
|---|---|
| Endpoint pengingat `/api/cron/reminders` | Aman. Menolak tanpa Bearer yang tepat (401), tidak menerima secret lewat URL, tertutup bila secret kosong. Dites |
| Webhook n8n | Aman. Semua webhook memakai Header Auth (`pbWebhookSecret1`), n8n tidak punya host publik. Dites dari isi workflow; uji langsung 403/200 sudah dilakukan di laptop 22 Nov 2026 |
| RPC agen Supabase | Aman. Ketiga RPC memanggil `piobot_agent_check()` dulu (hash SHA-256, minimal 32 karakter); kunci publishable hanya bisa menjalankan tiga RPC itu; semua tabel RLS dan tertutup untuk anon. Dites dari SQL |
| IP asli pengunjung (spec R3) | **Diperbaiki.** Lihat temuan 1 dan 2. Dites |
| Rahasia di repo publik | Tidak ada rahasia yang harus dirotasi. Lihat bagian pemindaian |
| Log container | **Diperbaiki** satu log yang mencetak objek error utuh (temuan 3). Sisanya aman. Dites |

## Temuan dan perbaikan

1. **Pembatas login bisa diakali bila ada proxy yang menambah header.** `clientIp` di
   `api/_lib/rate-limit.js` mengambil IP **pertama** di `X-Forwarded-For`. Di belakang Caddy (yang
   menimpa header) itu kebetulan benar, tapi di belakang proxy yang **menambah** IP ke header (Cloudflare
   Tunnel di cadangan PC, atau Caddy bila kelak `trusted_proxies` diisi) nilai pertama dikirim
   pengunjung sendiri: cukup ganti header tiap percobaan untuk menebak sandi PioChecker/Admin/pelanggan
   tanpa batas. Bila port web tidak sengaja dibuka, header palsu langsung dipercaya.
   **Perbaikan:** `clientIp` memakai IP **paling kanan** (yang ditulis proxy terdekat) dan hanya
   mempercayai header bila koneksi datang dari alamat lokal/privat (Caddy, cloudflared, laptop) atau di
   Vercel. Dari alamat publik langsung, IP koneksi yang dipakai. Empat tempat lain yang punya salinan
   logika lama (`api/enrich.js`, `api/_lib/research.js`, `api/_lib/shopee-handler.js`,
   `api/_lib/tiktokshop-handler.js`) kini memakai `clientIp` yang sama.
2. **Caddyfile bergantung pada perilaku bawaan yang tidak tertulis.** Caddy memang menimpa
   `X-Forwarded-For` bila `trusted_proxies` kosong, tapi hal itu hanya ada di komentar.
   **Perbaikan:** `header_up X-Forwarded-For {remote_host}` ditulis eksplisit di `reverse_proxy`, plus
   catatan untuk tidak menyalakan `log_credentials`. Tes memastikan baris itu ada, tidak ada
   `trusted_proxies`/`client_ip_headers`, hanya satu blok situs, dan hanya Caddy yang membuka port.
3. **Log error mencetak objek error utuh.** `api/enrich.js` menulis `console.error(..., err)`.
   **Perbaikan:** hanya `err.name` yang dicatat, sama dengan handler lain.

Tes baru (`test/security-audit.test.cjs`, 22 tes):

- IP pengunjung: satu IP dari Caddy dipakai; IP palsu di depan IP proxy diabaikan; header diabaikan bila
  web dihubungi langsung dari internet.
- Lewat server web sungguhan: 8 percobaan login lalu 429, walau tiap percobaan memakai
  `X-Forwarded-For` palsu yang berbeda; pengunjung lain tidak ikut terkunci.
- `/api/cron/reminders`: tanpa header, Bearer kosong, salah, beda satu karakter, tanpa "Bearer", skema
  lain, header lain, dan secret lewat query string semuanya 401; secret tepat lolos gerbang; server tanpa
  `CRON_SECRET` tetap 401.
- Webhook n8n (workflow laptop dan hasil build mode server): semua Header Auth, semua panggilan keluar
  lewat credential n8n, tidak ada JWT/kunci/Bearer tertulis di workflow, Hermes mengirim header dari
  `/opt/data/.env`, `WEBHOOK_URL` internal.
- SQL Supabase: isi `piobot_agent_check`, urutan cek di tiga RPC, daftar fungsi yang boleh dijalankan
  anon, RLS + revoke anon di semua tabel.
- Log: server dinyalakan dengan semua rahasia diisi nilai acak lalu dipaksa lewat jalur error (database
  tidak terjangkau, VAPID rusak, login, Bearer palsu); tidak satu pun nilai muncul di stdout/stderr.
  Pemeriksaan statis semua `console.*` di `api/`, `dev-server.cjs`, builder n8n, `cek-kesehatan.cjs`, dan
  semua `echo/log/die/printf` di script deploy/backup.

## Pemindaian rahasia di repo publik

Metode: `git log -p --all` (semua 76 commit dari semua branch lokal, `origin/*`, dan tag
`rollback/pre-piobot-unified-20261114`; semua ref di GitHub sudah ada lokal, kecuali
`refs/pull/1/merge` yang hanya gabungan commit yang sudah dipindai) dicocokkan dengan pola: JWT `eyJ…`
(service_role/anon), `GOCSPX-`, Google API key/OAuth token, ClickUp `pk_`, token bot Telegram,
`apify_api_`, `sb_secret_`, `sb_publishable_`, `sbp_`, `sk-`, token GitHub/AWS/Slack, blok private key,
URL Postgres bersandi, URL healthchecks, penetapan `*_SECRET/_TOKEN/_KEY/_PASSWORD=…`, VAPID private,
header `x-piobot-*-secret` bernilai, string hex ≥ 32 karakter, dan string acak entropi tinggi. Nama file
sensitif (`.env*`, `*.pem`, `credentials*`, `rclone*`) juga dicek. Nilai temuan tidak pernah dicetak.

| Jenis | Lokasi | Commit | Status |
|---|---|---|---|
| Kunci **publishable** Supabase (`sb_publishable_…`) | `docker/n8n/build-workflows.cjs`, `docker/n8n/workflows/pbRouterTiket001.json`, `docker/n8n/workflows/pbPSPostCron0001.json` | ditambah `41584b6`, dihapus `333b1ad` | Bukan rahasia (kunci publik). Tidak wajib dirotasi |
| Kunci **publishable** Supabase (sama) | `piosales/assets/index-*.js` (bundle PioSales, masih ada di HEAD) | `fa34642` | Bukan rahasia: memang disajikan ke browser. Tidak wajib dirotasi |

**Tidak ada rahasia yang harus dirotasi** (tidak ada service role, secret key, token, password, atau
private key di riwayat). Kunci publishable hanya bisa menjalankan RPC agen, yang menolak tanpa secret
agen (dites). Batasan: pemindaian berbasis pola dan entropi; rahasia berbentuk kata biasa tidak
terdeteksi. Ulangi pemindaian sebelum merge besar ke branch publik.

## Log container

- Web: log startup hanya mode, host:port, dan origin `APP_URL`. Log error hanya nama/status error,
  path (tanpa query), dan kode status penyedia. `/api/health` hanya `ok` dan `service`.
- Script deploy: `n8n-workflows.sh` mencetak URL project Supabase (bukan rahasia) dan mengirim kunci ke
  container lewat nama env (`-e NAMA`), tidak lewat argumen. `backup.sh`/`restore.sh` tidak memakai
  `set -x`, `pg_dump` (mode bawaan lewat image Docker) mendapat URL database lewat env
  (`-e SUPABASE_DB_URL`, tidak terlihat di `ps`; mode uji `PG_DUMP_BIN` memakai argumen, jangan dipakai di server),
  kunci backup masuk ke gpg lewat fd 3, ping healthchecks memakai `curl -fsS -o /dev/null` (pesan error
  curl tidak memuat path URL). Pesan gagal Hermes hanya status dan isi jawaban server.
- Caddy menyensor `Authorization`, `Cookie`, `Set-Cookie` di log secara default (jangan nyalakan
  `log_credentials`); Caddyfile tidak menyalakan access log.
- n8n, 9Router, Hermes: image pihak ketiga, tidak diubah. Data eksekusi n8n menyimpan isi permintaan
  dan jawaban (bukan credential); dihapus otomatis setelah 14 hari (`EXECUTIONS_DATA_MAX_AGE`).

## Belum bisa diverifikasi di sini (butuh server/Docker)

Docker tidak berjalan saat audit; uji berikut dijalankan Owner/agen di server setelah `docker compose up`.
Ganti `<host>` dengan `uji.itpio.id` sebelum peralihan dan `pioassist.itpio.id` sesudahnya.

```bash
# 1. Pengingat tanpa secret dari luar: harus 401
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/api/cron/reminders

# 2. Webhook n8n tanpa secret dari dalam jaringan Docker: harus 403
cd ~/pioassist/deploy/ec2
docker compose exec -T hermes-agent python3 - <<'PY'
import urllib.request, urllib.error
for path in ("piobot-router", "piostudio-pspost"):
    req = urllib.request.Request("http://n8n:5678/webhook/" + path, data=b"{}", method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        print(path, urllib.request.urlopen(req, timeout=10).status)
    except urllib.error.HTTPError as err:
        print(path, err.code)
PY

# 3. RPC agen dengan kunci publishable tanpa secret agen: harus 401/403 (bukan 200)
SB_URL=$(grep '^SUPABASE_URL=' .env | cut -d= -f2-)
SB_PUB=$(grep '^SUPABASE_PUBLISHABLE_KEY=' .env | cut -d= -f2-)
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$SB_URL/rest/v1/rpc/piobot_agent_claim" \
  -H "apikey: $SB_PUB" -H 'Content-Type: application/json' -d '{}'
unset SB_URL SB_PUB

# 4. Header palsu tidak menembus pembatas login (dari laptop). Percobaan ke-9 harus 429.
#    Mengunci login PioChecker/pelanggan dari IP laptop selama 15 menit (Owner tetap bisa lewat Google).
for i in $(seq 1 9); do
  curl -s -o /dev/null -w "%{http_code} " -X POST https://<host>/api/auth/staff \
    -H 'Content-Type: application/json' -H "X-Forwarded-For: 198.18.0.$i" \
    -d '{"action":"login","username":"","password":""}'
done; echo

# 5. Port internal tertutup, n8n/9Router tidak diteruskan Caddy
node deploy/ec2/cek-kesehatan.cjs https://<host> --probe-host <IP server>

# 6. Log startup bersih: cari pola kunci di log semua container (harus kosong)
docker compose logs --no-color 2>&1 | grep -E -c 'eyJ[A-Za-z0-9_-]{10,}\.|sb_secret_|GOCSPX-|pk_[0-9]+_|apify_api_|[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}'
```

## Catatan untuk Owner

- **Mode proxy Cloudflare untuk `pioassist`.** Biarkan record DNS `pioassist` (dan `uji`) **DNS only**
  (awan abu-abu). Bila diubah ke proxied (awan oranye), Caddy melihat IP Cloudflare sebagai pengunjung:
  tidak ada celah, tapi semua pengunjung dari satu edge Cloudflare berbagi kuota 8 login per 15 menit.
  Bila suatu saat proxy Cloudflare diperlukan, `trusted_proxies` perlu diisi rentang IP Cloudflare dan
  `{remote_host}` diganti `{client_ip}` (keputusan baru, ubah spec R3 dan tes).
- **Port web.** Jangan menambah `ports:` ke `piobot-web` atau membuka 8765 di security group. Tes dan
  cek kesehatan menjaga hal ini.
- **Sesudah peralihan:** hapus project Vercel PioBot beserta env-nya, Cloudflare Worker `reminders-cron`
  beserta secret-nya, dan job cron-job.org, lalu rotasi `PIOBOT_CRON_SECRET` sekali (RAHASIA.md
  bagian 6).
- **Di luar cakupan keamanan, ditemukan saat audit:** `api/cron/reminders.js` membaca
  `HEALTHCHECK_REMINDERS_URL`, tetapi `docker-compose.yml` dulu tidak meneruskan variabel itu ke web.
  Sudah diperbaiki di tiket 07: variabel ada di `env.example`, diteruskan ke web, dan diisi wizard.
  Catatan: ping ini membuktikan Hermes dan web hidup, belum membuktikan jalur publik lewat Caddy/HTTPS
  (spec W3); itu dicek di tiket 11/12.
