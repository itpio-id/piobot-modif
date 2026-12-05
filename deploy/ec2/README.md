# Kit server PioBot (Docker Compose)

Web PioBot + n8n + 9Router + Hermes + Caddy dalam satu `docker compose`. Portabel (spec Q12): hanya
Docker Compose, `.env`, dan backup; tanpa layanan khusus AWS. Database = Supabase cloud (Q1).

| File | Fungsi |
|---|---|
| `docker-compose.yml` | Semua service, batas memori tiket 03, `restart: unless-stopped`, log dibatasi, hanya Caddy membuka 80/443 |
| `Caddyfile` | `PUBLIC_HOST` (dan `TEST_HOST` bila diisi) diteruskan ke web. Tanpa `trusted_proxies`, X-Forwarded-For ditimpa IP asli (spec R3) |
| `RAHASIA.md` | Daftar semua rahasia: fungsi, tempat membuat/merotasi, dampak rotasi, apa yang di-restart (tanpa nilai) |
| `AUDIT.md` | Hasil audit keamanan sebelum dibuka ke internet (tiket 13): temuan, perbaikan, cara cek ulang |
| `web.Dockerfile` (+ `.dockerignore`) | Image web Node 24, daftar putih file, tanpa runtime scraper |
| `env.example` | Semua variabel tanpa nilai. Diisi ke `.env` server oleh wizard (izin 600) |
| `wizard-setup.sh` | Wizard langkah Owner (tiket 07): AWS, DNS, `.env` server, rclone, healthchecks.io, redirect OAuth |
| `siapkan-server.sh` | Persiapan Ubuntu 24.04 (Docker, Compose, rclone, gpg, swap 2 GB). User data EC2 atau lewat SSH |
| `n8n-workflows.sh` | Pasang ulang workflow Router Tiket + PSPost yang menunjuk Supabase REST |
| `cek-kesehatan.cjs` | Cek kesehatan satu host, jalankan dari laptop (titik uji 3) |
| `compose.uji-laptop.yml` | Tambahan untuk menguji kit di laptop tanpa mengganggu stack laptop |
| `backup/` | Backup dan restore (tiket 05) |

## Wizard setup server (Owner)

Langkah yang hanya bisa dilakukan Owner dipandu wizard. Jalankan dari Git Bash di laptop, di root repo:

```bash
bash deploy/ec2/wizard-setup.sh
```

| # | Tahap | Hasil |
|---|---|---|
| 1 | Alarm budget AWS | Budget `PioBot-kredit-AWS`, alert 100 dan 130 USD (kredit Free plan ±140 USD) |
| 2 | Key pair + security group | `pioassist-key.pem` di `~/.ssh`; `pioassist-sg`: SSH dari IPv4 laptop + EC2 Instance Connect `ap-southeast-2`, 80/443 publik |
| 3 | EC2 | `pioassist-server`: `c7i-flex.large` Sydney (akun menolak Singapore), Ubuntu 24.04, 30 GB gp3, proteksi terminasi, auto-recovery, user data `siapkan-server.sh` |
| 4 | Elastic IP | Alamat tetap terpasang ke server |
| 5 | Tes SSH + siapkan server | Docker, rclone, swap siap; repo di-clone ke `~/pioassist` |
| 6 | DNS Cloudflare | `uji.itpio.id` A → Elastic IP, **DNS only** (record lain tidak disentuh) |
| 7 | Password manager | Gerbang: `N8N_ENCRYPTION_KEY` dan `BACKUP_ENCRYPTION_KEY` sudah tersimpan |
| 8 | `.env` server | Semua variabel `env.example`; rahasia lewat input tersembunyi |
| 9 | healthchecks.io | Check dump harian, backup mingguan, jadwal Hermes → `HEALTHCHECK_*_URL` |
| 10 | rclone | Remote `gdrive` (client bawaan, scope `drive.file`) ke akun Drive 2 TB, folder `PioBot-Backup` |
| 11-12 | Google / ClickUp | Redirect untuk `pioassist`, `uji`, `cadangan` (`/api/auth/callback/google`, `/api/clickup/callback`) |

- Rahasia hanya diketik/ditempel tersembunyi (`read -s`), tidak pernah dicetak atau disimpan di laptop, dan
  dikirim lewat stdin SSH (bukan argumen perintah) ke `~/pioassist/deploy/ec2/.env` (umask 077, `chmod 600`).
- Bisa dijalankan ulang. Progres (hanya nilai non-rahasia: IP, path key, tanda selesai) di
  `~/.pioassist-wizard/state.env`. Tahap selesai dilewati; ketik nomornya untuk mengulang (mis. IP laptop
  berubah → tahap 2). Di `.env` server, Enter membiarkan nilai yang sudah ada.
- AWS CLI tidak wajib. Bila terpasang dan login, hasil tahap AWS ikut diperiksa (hanya baca).

## Tata letak di server

Repo di-clone ke `/home/ubuntu/pioassist`, kit di `/home/ubuntu/pioassist/deploy/ec2` (compose memakai
`../../docker/hermes-*` dan membangun web dari root repo). `.env` di folder kit, dibaca juga oleh backup.
Nama project compose `pioassist` menentukan nama volume `pioassist_*` yang dipakai default backup.

```bash
cd ~/pioassist/deploy/ec2
docker compose up -d --build
./n8n-workflows.sh          # sekali setelah volume n8n laptop dipulihkan
```

Hermes membaca skill, SOUL, dan script jadwal dari repo (`docker/hermes-*`, read-only), sama dengan stack
laptop. Secret cron (`PIOBOT_N8N_WEBHOOK_SECRET`, `PIOBOT_CRON_SECRET`, `API_SERVER_KEY`) ikut di
`/opt/data/.env` volume Hermes. `PIOBOT_CRON_SECRET` di `.env` server harus sama dengan nilai di sana.

Editor n8n / dashboard 9Router / dashboard Hermes lewat SSH tunnel (IP tetap di jaringan internal):

```bash
ssh -L 5678:172.30.10.10:5678 -L 20128:172.30.10.11:20128 -L 9119:172.30.10.12:9119 ubuntu@<server>
```

## Pembaruan ACC Gate sesuai blueprint

Urutannya penting. Sebelum langkah 1, web lama tetap jalan; web baru tanpa langkah 1 hanya menolak fitur barunya.

1. Supabase SQL Editor: jalankan `supabase/piobot_keluhan_v2.sql` (bila belum), lalu
   `supabase/piobot_blueprint_acc.sql`. Keduanya hanya menambah dan aman diulang.
2. Di server: ambil kode terbaru, lalu `cd ~/pioassist/deploy/ec2 && docker compose up -d --build`
   dan `docker compose restart hermes-agent` (skill `piosales-pgquo` dan skrip `acc_ajukan.py`).
3. `./n8n-workflows.sh` (router baru + workflow `pbAccSubmit00001`).
4. Salin `deploy/ec2/hermes3d/tim-pio.json` ke `/opt/hermes3d-kit/`, lalu
   `sudo bash /opt/hermes3d-kit/pasang-ulang.sh` (instruksi PioBot mengajukan hasil kantor ke ACC Gate).

### Laporan per agen + jalur lewat kepala divisi

1. Supabase SQL Editor: jalankan `supabase/piobot_kegiatan_agen.sql` (sesudah `piobot_blueprint_acc.sql`; aman diulang).
2. Web baru + `docker compose restart hermes-agent` (skrip `acc_ajukan.py` dan skill baru).
3. `./n8n-workflows.sh` (workflow `pbKegiatan000001` + `pbAccSubmit00001` yang mewajibkan kepala divisi).
4. `sudo cp -r ~/pioassist/deploy/ec2/hermes3d/. /opt/hermes3d-kit/`, lalu
   `sudo bash /opt/hermes3d-kit/pasang-ulang.sh` (adapter dengan pencatat kegiatan dan `tim-pio.json` baru).
5. Cek: `node scripts/audit-blueprint.cjs --live --json` di kontainer web.

## Cek kesehatan

```bash
node deploy/ec2/cek-kesehatan.cjs https://uji.itpio.id --probe-host <IP server>
```

Halaman utama 200, empat header keamanan dari `vercel.json`, `/blueprint` 200, `/api/health`, callback
Google tidak 404, alamat n8n/9Router tidak diteruskan Caddy, dan port 5678/20128/8765/8642/9119 tertutup.
Isi `--probe-host` dengan IP server bila DNS lewat proxy Cloudflare.

Periksa juga di server bahwa 9Router tidak membuka tunnel sendiri:
`docker compose logs 9router | grep -i tunnel` harus kosong (lihat catatan tunnel di bawah).

## Uji di laptop

Stack laptop tetap jalan. Volume uji diisi salinan (volume laptop hanya dipasang `:ro`):

```bash
for p in "docker_n8n-data n8n" "docker_9router-data 9router" "hermes_isolated_data hermes"; do set -- $p
  docker run --rm -v "$1:/s:ro" -v "pioassist-uji_$2_data:/d" alpine cp -a /s/. /d/; done
```

Sebelum menyalakan: matikan tunnel 9Router di salinan (`settings.tunnelEnabled=false`) dan jeda job
pengingat di `cron/jobs.json` salinan Hermes. Env uji berisi `UJI_*` (database pengganti), `PUBLIC_HOST=localhost`,
`APP_URL=https://localhost:18443`, kunci n8n dari file `config` salinan n8n.

```bash
docker compose -p pioassist-uji -f docker-compose.yml -f compose.uji-laptop.yml --env-file <env uji> up -d --build
COMPOSE_PROJECT_NAME=pioassist-uji COMPOSE_FILE="docker-compose.yml;compose.uji-laptop.yml" COMPOSE_ENV_FILES=<env uji> \
  ENV_FILE=<env uji> PIOBOT_REST_URL=http://uji-rest:3000 PIOBOT_REST_APIKEY=uji ./n8n-workflows.sh
node cek-kesehatan.cjs https://localhost:18443 --insecure --probe-host <IP LAN laptop>
docker compose -p pioassist-uji -f docker-compose.yml -f compose.uji-laptop.yml --env-file <env uji> down -v --rmi local
docker volume rm pioassist-uji_n8n_data pioassist-uji_9router_data pioassist-uji_hermes_data
```

## Catatan sebelum server

- **Supabase cloud** sudah punya tiket/RPC agen (`pioassist_phase1.sql`) dan hash secret agen n8n. Yang
  belum ada: tabel dari `supabase/piobot_unified_workspace.sql` dan `supabase/piobot_guest_leads.sql`
  (integrasi, langganan push, log notifikasi, kategori markup, kredensial staf, guest leads). Owner
  menjalankan kedua file itu di SQL Editor Supabase sebelum uji di `uji.itpio.id`. Isi tabel-tabel itu di
  laptop sekarang ada di database lokal; pindahkan atau hubungkan ulang (Google/ClickUp, push) diputuskan Owner.
- **Tunnel 9Router**: pengaturan 9Router laptop masih `tunnelEnabled=true` (quick tunnel Cloudflare).
  9Router menyalakan ulang tunnel itu saat start, yang membuka dashboard ke internet. Matikan Tunnel di
  dashboard 9Router laptop sebelum ekspor volume (tiket 06).
- **Sertifikat**: selama `PUBLIC_HOST` belum diarahkan ke server, Caddy gagal mendapat sertifikat untuk host
  itu dan mencoba ulang sendiri; `TEST_HOST` tetap jalan.
