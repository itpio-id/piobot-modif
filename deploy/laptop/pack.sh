#!/usr/bin/env bash
# Dipanggil export-volumes.ps1, bukan langsung. Memakai fungsi kit backup server (lib.sh) supaya
# isi volume, pola exclude, dan enkripsi arsip persis sama dengan backup.sh full.
#   pack.sh STAGE OUT TAR_IMAGE kunci=volume...
# STAGE sudah berisi manifest.txt, app-version.txt, env/.env. Volume dibaca read-only lewat
# container sekali pakai ke STAGE/volumes/<kunci>.tar, lalu STAGE di-tar.gz + gpg ke OUT.
# Kunci enkripsi dari env BACKUP_ENCRYPTION_KEY.
set -euo pipefail
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../ec2/backup" && pwd)"
# shellcheck source=../ec2/backup/lib.sh
. "$KIT_DIR/lib.sh"

(($# >= 4)) || die "pakai: pack.sh STAGE OUT TAR_IMAGE kunci=volume..."
stage="$(to_posix "$1")"; out="$(to_posix "$2")"; image="$3"; shift 3
DOCKER="${DOCKER_BIN:-docker}"
require_key
exclude_args
mkdir -p "$stage/volumes"

for spec in "$@"; do
  key="$(spec_key "$spec")"; name="$(spec_name "$spec")"
  log "arsip volume $key ($name), read-only"
  # Stack laptop boleh masih jalan: tar keluar dengan kode 1 bila ada file berubah saat dibaca
  # (log, database). Itu peringatan, bukan gagal. Untuk ekspor final, hentikan stack dulu.
  rc=0
  "$DOCKER" run --rm -v "$name:/src:ro" "$image" \
    tar -C /src --numeric-owner "${EXCLUDES[@]}" -cf - . > "$stage/volumes/$key.tar" || rc=$?
  ((rc == 0 || rc == 1)) || die "gagal membaca volume $name (kode $rc)"
  ((rc == 0)) || log "peringatan: ada file di $name yang berubah saat dibaca (container masih jalan)"
done

log "enkripsi arsip"
tar -C "$stage" --numeric-owner -czf - . | gpg_encrypt "$out"
