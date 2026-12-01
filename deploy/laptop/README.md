# Ekspor data laptop ke server

Memindahkan isi volume n8n, 9Router, dan Hermes dari stack Docker laptop (`docker/docker-compose.yml`)
ke server, dalam format arsip yang sama dengan `deploy/ec2/backup/backup.sh full`. Server memulihkannya
dengan `restore.sh` yang sama.

| File | Fungsi |
|---|---|
| `export-volumes.ps1` | Satu perintah: volume laptop -> `piobot-laptop-full-<tanggal>.tar.gz.gpg` |
| `copy-n8n-key.ps1` | Salin `N8N_ENCRYPTION_KEY` dari volume n8n ke clipboard tanpa ditampilkan |
| `pack.sh`, `common.ps1` | Dipakai kedua script di atas (dan `deploy/cadangan`), tidak dijalankan langsung |

Arah sebaliknya (backup server dari Drive -> stack cadangan di PC, `cadangan.itpio.id`): lihat
[`deploy/cadangan/README.md`](../cadangan/README.md), perintah `nyalakan-cadangan.ps1` dan `matikan-cadangan.ps1`.

Prasyarat: Docker Desktop jalan, Git for Windows (bash, tar, gpg). Volume dibaca **read-only** lewat
container sekali pakai `ubuntu:24.04`; container dan volume live tidak dihentikan atau diubah.
Tes: `node --test "test/*.test.cjs"` (file `test/laptop-export.test.cjs`, hanya jalan di Windows + Docker).

## Isi arsip

Sama dengan format 1 di `deploy/ec2/backup/README.md`, dengan perbedaan:

- `volumes/n8n.tar`, `volumes/9router.tar`, `volumes/hermes.tar`. Tidak ada `caddy` dan tidak ada `db/`
  (database lokal laptop tidak dibawa, Q15). Pola `exclude.txt` kit backup ikut dipakai.
- `env/.env` **bukan** `.env` server lengkap. Isinya hanya `N8N_ENCRYPTION_KEY` yang dibaca dari file
  `config` di volume n8n (W10: kunci tidak dibuat baru).
- `manifest.txt` berisi `source=laptop`. `app-version.txt` mencatat image tiap container yang memakai
  volume itu, termasuk `image.n8n.id` dan `image.n8n.version`, supaya server memakai versi n8n yang sama.

Default volume: `n8n=docker_n8n-data 9router=docker_9router-data hermes=hermes_isolated_data`
(project compose `docker`). Ganti dengan `-Volumes "kunci=volume ..."` bila berbeda.

## Langkah Owner

1. **Simpan kunci n8n di password manager.** Dari folder repo:

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\laptop\copy-n8n-key.ps1
   ```

   Kunci masuk clipboard (tidak tampil, tidak masuk riwayat clipboard Windows). Tempel di password manager
   sebagai `PioBot N8N_ENCRYPTION_KEY`, lalu tekan Enter supaya clipboard dikosongkan.

2. **Buat kunci enkripsi backup baru** di password manager (minimal 12 karakter, sebaiknya 32 acak),
   entri `PioBot BACKUP_ENCRYPTION_KEY`. Kunci yang sama dipakai di `.env` server.

3. **Hentikan stack laptop** pada malam peralihan (Q18) supaya database n8n dan Hermes tersalin utuh.
   Script hanya memberi peringatan bila container masih jalan; untuk uji boleh dibiarkan jalan.

4. **Ekspor:**

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\laptop\export-volumes.ps1
   ```

   Kunci backup diketik tersembunyi dua kali (tidak tampil dan tidak masuk riwayat terminal). Jangan
   mengisi `$env:BACKUP_ENCRYPTION_KEY = '...'` di terminal, karena baris itu tersimpan di riwayat.
   Hasil: `Documents\piobot-laptop-full-<tanggal>.tar.gz.gpg` plus ukuran dan SHA256. Opsi:
   `-OutFile <path>`, `-Force` (timpa), `-Volumes`, `-BashPath`.

5. **Salin arsip ke server** (mis. `scp`) dan cocokkan SHA256 (`sha256sum`).

6. **Pulihkan di server**, setelah `.env` server berisi `N8N_ENCRYPTION_KEY` dari password manager dan
   `BACKUP_ENCRYPTION_KEY`, dengan stack server berhenti:

   ```bash
   cd deploy/ec2/backup
   RESTORE_VOLUMES="n8n=pioassist_n8n_data 9router=pioassist_9router_data hermes=pioassist_hermes_data" \
   RESTORE_ENV_FILE=../restore-meta/laptop.env \
     ./restore.sh ~/piobot-laptop-full-<tanggal>.tar.gz.gpg
   k() { sed -n 's/^N8N_ENCRYPTION_KEY=//p' "$1"; }     # cocokkan tanpa mencetak kunci
   [ "$(k ../restore-meta/laptop.env)" = "$(k ../.env)" ] && echo "kunci n8n sama" || echo "KUNCI N8N BEDA"
   ```

   `RESTORE_VOLUMES` wajib karena arsip laptop tidak berisi `caddy`. `RESTORE_ENV_FILE` wajib supaya
   `.env` server tidak ditimpa file berisi satu kunci saja. Sesuaikan nama volume dengan compose server.
   Bila `N8N_ENCRYPTION_KEY` di `.env` server berbeda dengan `config` di volume, n8n menolak jalan
   ("Mismatching encryption keys").
