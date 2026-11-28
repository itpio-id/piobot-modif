#!/usr/bin/env bash
# Pulihkan backup PioBot buatan backup.sh (atau ekspor laptop berformat sama).
#   restore.sh [--force] [ARSIP]   ARSIP = file .tar.gz.gpg lokal. Tanpa ARSIP: ambil
#                                  terbaru/piobot-full.tar.gz.gpg dari Drive (atau BACKUP_LOCAL_DEST).
#   restore.sh --db [ARSIP]        ambil dump database saja (terbaru/piobot-db.tar.gz.gpg)
# Urutan: dekripsi -> cek isi -> pulihkan volume -> salin .env -> simpan dump DB + versi aplikasi
# ke RESTORE_META_DIR. Volume tujuan harus kosong, kecuali --force (isinya dihapus dulu).
# Database Supabase TIDAK ditimpa otomatis; dump hanya disimpan, perintah pg_restore dicetak.
set -euo pipefail
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$KIT_DIR/lib.sh"

WORK=""
cleanup() { [[ -n "$WORK" ]] && rm -rf "$WORK"; true; }

manifest_get() { sed -n "s/^$1=//p" "$WORK/x/manifest.txt" | head -n 1; }

target_is_empty() {
  local name="$1"
  if [[ -n "$RESTORE_VOLUME_DIR" ]]; then
    [[ ! -d "$RESTORE_VOLUME_DIR/$name" || -z "$(ls -A "$RESTORE_VOLUME_DIR/$name")" ]]
  else
    "$DOCKER" volume inspect "$name" >/dev/null 2>&1 || return 0
    [[ -z "$("$DOCKER" run --rm -v "$name:/dst:ro" "$TAR_IMAGE" ls -A /dst | head -n 1)" ]]
  fi
}

restore_volume() {
  local key="$1" name="$2" tarfile="$WORK/x/volumes/$1.tar"
  log "pulihkan volume $key -> $name"
  if [[ -n "$RESTORE_VOLUME_DIR" ]]; then
    local dir="$RESTORE_VOLUME_DIR/$name"
    ((FORCE)) && rm -rf "$dir"
    mkdir -p "$dir"
    tar -C "$dir" -xf "$tarfile"
  else
    [[ -z "$("$DOCKER" ps -q --filter "volume=$name")" ]] ||
      die "volume $name sedang dipakai container yang jalan. Hentikan stack dulu (docker compose stop)."
    "$DOCKER" volume create "$name" >/dev/null
    "$DOCKER" run --rm -i -v "$name:/dst" "$TAR_IMAGE" sh -c \
      'if [ "$1" = 1 ]; then find /dst -mindepth 1 -delete; fi; tar -C /dst --numeric-owner -xpf -' \
      sh "$FORCE" < "$tarfile"
  fi
}

restore_env() {
  local src="$WORK/x/env/.env"
  [[ -f "$src" ]] || die "arsip tidak berisi .env"
  mkdir -p "$(dirname "$RESTORE_ENV_FILE")"
  if [[ -f "$RESTORE_ENV_FILE" ]] && ! cmp -s "$src" "$RESTORE_ENV_FILE"; then
    local keep
    keep="$RESTORE_ENV_FILE.sebelum-restore-$(date +%Y%m%d-%H%M%S)"
    cp -p "$RESTORE_ENV_FILE" "$keep"
    log ".env lama disimpan di $keep"
  fi
  cp "$src" "$RESTORE_ENV_FILE"
  chmod 600 "$RESTORE_ENV_FILE"
  log ".env dipulihkan ke $RESTORE_ENV_FILE"
}

save_meta() {
  mkdir -p "$RESTORE_META_DIR"
  chmod 700 "$RESTORE_META_DIR"
  cp "$WORK/x/manifest.txt" "$RESTORE_META_DIR/"
  [[ -f "$WORK/x/app-version.txt" ]] && cp "$WORK/x/app-version.txt" "$RESTORE_META_DIR/"
  if [[ -d "$WORK/x/db" ]]; then
    rm -rf "$RESTORE_META_DIR/db"
    cp -R "$WORK/x/db" "$RESTORE_META_DIR/db"
  fi
  true
}

main() {
  FORCE=0
  local mode=full archive=""
  while (($#)); do
    case "$1" in
      --force) FORCE=1 ;;
      --db) mode=db ;;
      -h|--help) sed -n '2,9p' "$0"; return ;;
      -*) die "opsi tidak dikenal: $1" ;;
      *) archive="$(to_posix "$1")" ;;
    esac
    shift
  done

  load_config
  require_key
  RESTORE_VOLUMES="${RESTORE_VOLUMES:-$BACKUP_VOLUMES}"
  RESTORE_VOLUME_DIR="$(to_posix "${RESTORE_VOLUME_DIR:-}")"
  RESTORE_ENV_FILE="$(to_posix "${RESTORE_ENV_FILE:-$BACKUP_ENV_FILE}")"
  RESTORE_META_DIR="$(to_posix "${RESTORE_META_DIR:-$KIT_DIR/../restore-meta}")"
  umask 077
  WORK="$(mktemp -d)"
  trap cleanup EXIT

  if [[ -z "$archive" ]]; then
    archive="$WORK/arsip.tar.gz.gpg"
    log "ambil terbaru/piobot-$mode.tar.gz.gpg"
    dest_get "terbaru/piobot-$mode.tar.gz.gpg" "$archive"
  fi
  [[ -f "$archive" ]] || die "arsip tidak ada: $archive"

  # Dekripsi + bongkar ke folder kerja dulu; target baru disentuh setelah semua cek lolos.
  mkdir -p "$WORK/x"
  if ! gpg_decrypt "$archive" 2>"$WORK/gpg.err" | tar -C "$WORK/x" -xzf - 2>>"$WORK/gpg.err"; then
    die "arsip tidak bisa dibuka: kunci salah atau arsip rusak"
  fi
  [[ -f "$WORK/x/manifest.txt" && "$(manifest_get format)" == 1 ]] || die "arsip bukan backup PioBot format 1"
  local kind
  kind="$(manifest_get kind)"
  log "arsip $kind tanggal $(manifest_get date), dibuat $(manifest_get created) di $(manifest_get host)"

  if [[ "$kind" == full ]]; then
    local spec key name
    for spec in $RESTORE_VOLUMES; do
      key="$(spec_key "$spec")"
      [[ -f "$WORK/x/volumes/$key.tar" ]] || die "arsip tidak berisi volume '$key'"
    done
    if ((!FORCE)); then
      for spec in $RESTORE_VOLUMES; do
        name="$(spec_name "$spec")"
        target_is_empty "$name" || die "volume tujuan '$name' tidak kosong. Pakai --force untuk menimpa."
      done
    fi
    for spec in $RESTORE_VOLUMES; do restore_volume "$(spec_key "$spec")" "$(spec_name "$spec")"; done
    restore_env
  fi
  save_meta

  log "metadata, versi aplikasi, dan dump database ada di $RESTORE_META_DIR"
  [[ -f "$RESTORE_META_DIR/app-version.txt" ]] && sed 's/^/  /' "$RESTORE_META_DIR/app-version.txt" >&2
  log "database tidak ditimpa. Bila perlu: pg_restore --clean --if-exists --no-owner --no-privileges -d \"\$SUPABASE_DB_URL\" $RESTORE_META_DIR/db/supabase.dump"
}

main "$@"
