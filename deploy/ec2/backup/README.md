# Backup dan restore PioBot (server)

Menggantikan `deploy/ec2/backup.sh` lama (tar volume ke disk server sendiri).

| File | Fungsi |
|---|---|
| `backup.sh db` | Dump Supabase harian → `terbaru/piobot-db.tar.gz.gpg` |
| `backup.sh full` | Dump + volume + `.env` + versi aplikasi → `terbaru/piobot-full.tar.gz.gpg`, dan sekali per semester `arsip/<tahun>-H1\|H2/piobot-full-<tanggal>.tar.gz.gpg` |
| `backup.sh semester [TGL]` | Cetak nama semester (1 Jan-30 Jun = H1, 1 Jul-31 Des = H2) |
| `restore.sh [--force] [ARSIP]` | Kebalikan `full`: dekripsi, pulihkan volume, salin `.env`, simpan dump DB + versi ke `restore-meta/` |
| `restore.sh --db [ARSIP]` | Ambil dump database saja |
| `exclude.txt` | Pola yang tidak ikut backup (video, binary/profil browser). Boleh ditambah. |
| `crontab.example` | Jadwal harian + mingguan. Tidak dipasang otomatis. |

Tes: `node --test "test/*.test.cjs"` (file `test/backup-restore.test.cjs`).

## Enkripsi: gpg simetris

Arsip = `tar.gz` yang dienkripsi gpg (OpenPGP, AES256, passphrase = `BACKUP_ENCRYPTION_KEY`).
Dipilih karena sudah ada di Ubuntu 24.04 dan ikut terpasang bersama Git for Windows, jadi
server, laptop (tiket 06), dan PC cadangan (tiket 10) memakai alat yang sama tanpa instalasi
tambahan, dan passphrase bisa dibaca dari env (cron tidak punya terminal). Arsip
terautentikasi: kunci salah atau file rusak = gagal, bukan isi acak.

Buka manual di PC (Git Bash), kunci diketik tersembunyi:

```bash
gpg --pinentry-mode loopback -d piobot-full.tar.gz.gpg | tar -tzf -
```

## Isi arsip (format 1)

```
manifest.txt        format=1, kind=full|db, date, semester, created, host, volumes
app-version.txt     commit=<git sha>, dirty=yes|no, image.<service>=<image:tag>   (full)
db/supabase.dump    pg_dump --format=custom --no-owner --no-privileges
volumes/<kunci>.tar isi volume (tar, numeric owner), tanpa pola exclude.txt          (full)
env/.env            salinan .env server                                             (full)
```

`<kunci>` adalah nama logis (`n8n`, `9router`, `hermes`, `caddy`), bukan nama volume docker,
supaya arsip bisa dipulihkan ke volume bernama lain (laptop/PC). Ekspor laptop memakai format yang
sama, lihat `deploy/laptop/README.md` (cara restore-nya butuh `RESTORE_VOLUMES` dan `RESTORE_ENV_FILE`).

## Variabel env

Dibaca dari environment, atau dari `BACKUP_ENV_FILE` (default `../.env`, yaitu `.env` server)
tanpa dieksekusi. Nilai rahasia hanya di `.env` server, tidak di repo.

| Nama | Wajib | Isi |
|---|---|---|
| `BACKUP_ENCRYPTION_KEY` | ya | Passphrase enkripsi. Simpan juga di password manager. |
| `SUPABASE_DB_URL` | ya | Connection string **pooler mode session** (IPv4, port 5432) dari dashboard Supabase. |
| `HEALTHCHECK_DB_URL` | tidak | URL ping check "dump harian" healthchecks.io |
| `HEALTHCHECK_FULL_URL` | tidak | URL ping check "backup mingguan" |
| `BACKUP_REMOTE` | tidak | Remote rclone + folder, default `gdrive:PioBot-Backup` |
| `BACKUP_VOLUMES` | tidak | `kunci=volume_docker` dipisah spasi. Default `n8n=pioassist_n8n_data 9router=pioassist_9router_data hermes=pioassist_hermes_data caddy=pioassist_caddy_data`. Sesuaikan dengan compose tiket 04. |
| `BACKUP_COMPOSE_PROJECT` | tidak | Nama project compose untuk mencatat image; kosong = semua container yang jalan |
| `APP_COMMIT` | tidak | Dipakai bila folder aplikasi bukan checkout git |
| `RESTORE_VOLUMES` | tidak | Pemetaan saat restore, default = `BACKUP_VOLUMES`. Boleh sebagian. |

Opsi lain (jarang): `BACKUP_ENV_FILE`, `BACKUP_APP_DIR` (folder git untuk commit, default kit
ini), `PG_DUMP_IMAGE` (default `postgres:17-alpine`), `PG_DUMP_BIN` (pakai pg_dump lokal),
`BACKUP_TAR_IMAGE` (default `ubuntu:24.04`), `RESTORE_ENV_FILE`, `RESTORE_META_DIR`,
`BACKUP_LOCK_FILE`. Mode uji: `BACKUP_LOCAL_DEST=<folder>` (pengganti Drive, tanpa rclone),
`BACKUP_VOLUME_DIR` / `RESTORE_VOLUME_DIR` (folder biasa sebagai pengganti volume docker),
`BACKUP_DATE=YYYY-MM-DD`.

## Di server

1. Prasyarat: docker, gpg, curl, rclone (`sudo apt install rclone`), user di grup docker.
2. `rclone config`: remote `gdrive`, client bawaan rclone, scope `drive.file` (wizard tiket 07).
3. Isi variabel di `.env` server, lalu uji: `./backup.sh db` dan `./backup.sh full`.
4. Pasang jadwal dari `crontab.example`.

`terbaru/` selalu ditimpa (versi lama tetap 30 hari di Trash Drive). Arsip semester diunggah
dengan `--immutable`, jadi tidak pernah ditimpa. Salin `arsip/` ke folder lain sebulan sekali
(risiko R5: token rclone bisa menghapus file buatannya sendiri).

## Restore

```bash
docker compose stop                # volume tidak boleh dipakai container yang jalan
./restore.sh                       # ambil terbaru/ dari Drive; volume tujuan harus kosong
./restore.sh --force arsip.gpg     # timpa volume yang sudah berisi (isinya dihapus dulu)
```

`.env` lama yang berbeda disimpan sebagai `.env.sebelum-restore-<waktu>`. Database Supabase
tidak ditimpa otomatis; dump ada di `restore-meta/db/supabase.dump` dan perintah `pg_restore`
dicetak. Versi aplikasi ada di `restore-meta/app-version.txt`.
