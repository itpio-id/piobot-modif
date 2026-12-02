#!/usr/bin/env bash
# Backup PioBot terenkripsi ke Google Drive (rclone) atau ke folder lokal (mode uji).
#   backup.sh db                 dump Supabase saja        -> terbaru/piobot-db.tar.gz.gpg
#   backup.sh full               dump + volume + .env + versi -> terbaru/piobot-full.tar.gz.gpg
#                                dan, bila semester ini belum punya, arsip/<tahun>-H1|H2/
#   backup.sh semester [TGL]     cetak nama semester untuk tanggal (default hari ini)
# Semua konfigurasi dari env / .env server. Lihat README.md di folder ini.
set -euo pipefail
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$KIT_DIR/lib.sh"

WORK=""
HC_URL=""
on_exit() {
  local code="$1"
  [[ -n "$WORK" ]] && rm -rf "$WORK"
  if ((code != 0)); then
    hc_ping "$HC_URL" /fail "backup gagal di $(hostname 2>/dev/null): ${LAST_ERROR:-kode keluar $code}"
  fi
}

dump_db() {
  local out="$1"
  [[ -n "${SUPABASE_DB_URL:-}" ]] || die "SUPABASE_DB_URL kosong (koneksi pooler Supabase mode session)"
  log "dump database Supabase"
  if [[ -n "${PG_DUMP_BIN:-}" ]]; then
    "$PG_DUMP_BIN" --format=custom --no-owner --no-privileges --dbname="$SUPABASE_DB_URL" > "$out"
  else
    # pg_dump dari image resmi supaya versinya >= versi server Supabase.
    export SUPABASE_DB_URL
    "$DOCKER" run --rm -e SUPABASE_DB_URL "${PG_DUMP_IMAGE:-postgres:17-alpine}" sh -c \
      'exec pg_dump --format=custom --no-owner --no-privileges --dbname="$SUPABASE_DB_URL"' > "$out"
  fi
  [[ -s "$out" ]] || die "hasil dump database kosong"
}

archive_volume() {
  local key="$1" name="$2" out="$3" rc=0
  log "arsip volume $key ($name)"
  # Stack tetap jalan saat backup (cron): tar keluar dengan kode 1 bila ada file berubah saat dibaca
  # (log, socket, database Hermes). Itu peringatan, bukan gagal; kode lain tetap menggagalkan backup.
  if [[ -n "$BACKUP_VOLUME_DIR" ]]; then
    [[ -d "$BACKUP_VOLUME_DIR/$name" ]] || die "folder volume tidak ada: $BACKUP_VOLUME_DIR/$name"
    tar -C "$BACKUP_VOLUME_DIR/$name" --numeric-owner "${EXCLUDES[@]}" -cf "$out" . || rc=$?
  else
    "$DOCKER" volume inspect "$name" >/dev/null 2>&1 || die "volume docker tidak ada: $name"
    "$DOCKER" run --rm -v "$name:/src:ro" "$TAR_IMAGE" \
      tar -C /src --numeric-owner "${EXCLUDES[@]}" -cf - . > "$out" || rc=$?
  fi
  ((rc == 0 || rc == 1)) || die "gagal membaca volume $name (kode tar $rc)"
  ((rc == 0)) || log "peringatan: ada file di $name yang berubah saat dibaca (container jalan)"
}

write_app_version() {
  local out="$1" commit="" dirty="" app_dir
  # git di Git Bash adalah program Windows: butuh path C:/..., bukan /c/...
  app_dir="$(to_native "${BACKUP_APP_DIR:-$KIT_DIR}")"
  if commit="$(git -c safe.directory='*' -C "$app_dir" rev-parse HEAD 2>/dev/null)"; then
    if [[ -n "$(git -c safe.directory='*' -C "$app_dir" status --porcelain --untracked-files=no 2>/dev/null)" ]]; then
      dirty="yes"; else dirty="no"; fi
  else
    commit="${APP_COMMIT:-unknown}"; dirty="unknown"
  fi
  {
    echo "commit=$commit"
    echo "dirty=$dirty"
    local filter=() svc image
    [[ -n "${BACKUP_COMPOSE_PROJECT:-}" ]] && filter=(--filter "label=com.docker.compose.project=$BACKUP_COMPOSE_PROJECT")
    "$DOCKER" ps "${filter[@]}" --format '{{.Label "com.docker.compose.service"}} {{.Image}}' 2>/dev/null |
      while read -r svc image; do [[ -n "$image" ]] && echo "image.${svc:-unknown}=$image"; done || true
  } > "$out"
}

write_manifest() {
  local out="$1" kind="$2" volumes="${3:-}"
  {
    echo "format=1"
    echo "kind=$kind"
    echo "date=$RUN_DATE"
    echo "semester=$SEMESTER"
    echo "created=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "host=$(hostname 2>/dev/null || echo unknown)"
    [[ -n "$volumes" ]] && echo "volumes=$volumes"
    true
  } > "$out"
}

pack() {
  local stage="$1" out="$2"
  tar -C "$stage" --numeric-owner -czf - . | gpg_encrypt "$out"
}

run_full() {
  local stage="$WORK/stage" spec key keys=()
  mkdir -p "$stage/db" "$stage/volumes" "$stage/env"
  exclude_args
  dump_db "$stage/db/supabase.dump"
  for spec in $BACKUP_VOLUMES; do
    key="$(spec_key "$spec")"
    archive_volume "$key" "$(spec_name "$spec")" "$stage/volumes/$key.tar"
    keys+=("$key")
  done
  [[ -f "$BACKUP_ENV_FILE" ]] || die "file .env tidak ada: $BACKUP_ENV_FILE"
  cp "$BACKUP_ENV_FILE" "$stage/env/.env"
  write_app_version "$stage/app-version.txt"
  write_manifest "$stage/manifest.txt" full "${keys[*]}"
  pack "$stage" "$WORK/piobot-full.tar.gz.gpg"

  dest_put "$WORK/piobot-full.tar.gz.gpg" "terbaru/piobot-full.tar.gz.gpg"
  log "terunggah: terbaru/piobot-full.tar.gz.gpg"
  if dest_list "arsip/$SEMESTER" | grep -q '^piobot-full-.*\.tar\.gz\.gpg$'; then
    log "arsip semester $SEMESTER sudah ada, dilewati"
  else
    dest_put_once "$WORK/piobot-full.tar.gz.gpg" "arsip/$SEMESTER/piobot-full-$RUN_DATE.tar.gz.gpg"
    log "terunggah: arsip/$SEMESTER/piobot-full-$RUN_DATE.tar.gz.gpg"
  fi
}

run_db() {
  local stage="$WORK/stage"
  mkdir -p "$stage/db"
  dump_db "$stage/db/supabase.dump"
  write_manifest "$stage/manifest.txt" db
  pack "$stage" "$WORK/piobot-db.tar.gz.gpg"
  dest_put "$WORK/piobot-db.tar.gz.gpg" "terbaru/piobot-db.tar.gz.gpg"
  log "terunggah: terbaru/piobot-db.tar.gz.gpg"
}

main() {
  local cmd="${1:-}"
  case "$cmd" in
    semester) semester_for_date "${2:-$(date +%F)}"; return ;;
    db|full) ;;
    *) die "pakai: backup.sh db|full|semester [YYYY-MM-DD]" ;;
  esac
  load_config
  if [[ "$cmd" == db ]]; then HC_URL="${HEALTHCHECK_DB_URL:-}"; else HC_URL="${HEALTHCHECK_FULL_URL:-}"; fi
  trap 'on_exit $?' EXIT
  hc_ping "$HC_URL" /start

  # Cegah dump harian dan backup mingguan jalan bersamaan.
  if command -v flock >/dev/null 2>&1; then
    exec 9>"${BACKUP_LOCK_FILE:-${TMPDIR:-/tmp}/piobot-backup.lock}"
    flock -w 3600 9 || die "backup lain masih berjalan"
  fi
  require_key
  RUN_DATE="${BACKUP_DATE:-$(date +%F)}"
  SEMESTER="$(semester_for_date "$RUN_DATE")"
  umask 077
  WORK="$(mktemp -d)"
  "run_$cmd"
  log "backup $cmd selesai"
  hc_ping "$HC_URL" ""
}

main "$@"
