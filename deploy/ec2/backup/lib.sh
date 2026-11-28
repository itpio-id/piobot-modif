# Fungsi bersama backup.sh dan restore.sh. Di-source, bukan dijalankan langsung.
# shellcheck shell=bash

# Git Bash (Windows): jangan ubah argumen "/src" dsb. jadi path Windows saat memanggil docker.
export MSYS_NO_PATHCONV=1

LAST_ERROR=""
die() { LAST_ERROR="$*"; echo "GAGAL: $*" >&2; exit 1; }
log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >&2; }

# Path dari env bisa berbentuk C:\... saat dijalankan dari Windows; GNU tar butuh bentuk /c/...
to_posix() {
  if [[ -n "$1" ]] && command -v cygpath >/dev/null 2>&1; then cygpath -u "$1"; else printf '%s\n' "$1"; fi
}
# Untuk program Windows asli (git.exe) di Git Bash, yang tidak mengerti /c/...
to_native() {
  if [[ -n "$1" ]] && command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

# Nama semester untuk tanggal YYYY-MM-DD: Januari-Juni = <tahun>-H1, Juli-Desember = <tahun>-H2.
semester_for_date() {
  local d="$1"
  [[ "$d" =~ ^([0-9]{4})-([0-9]{2})-([0-9]{2})$ ]] || die "tanggal harus YYYY-MM-DD: '$d'"
  local year="${BASH_REMATCH[1]}" month=$((10#${BASH_REMATCH[2]})) day=$((10#${BASH_REMATCH[3]}))
  ((month >= 1 && month <= 12 && day >= 1 && day <= 31)) || die "tanggal tidak valid: '$d'"
  if ((month <= 6)); then echo "${year}-H1"; else echo "${year}-H2"; fi
}

# Baca variabel tertentu dari file .env tanpa mengeksekusinya (nilai bisa berisi $, spasi, dsb).
# Variabel yang sudah diisi di environment proses tidak ditimpa.
load_env_keys() {
  local file="$1"; shift
  [[ -f "$file" ]] || return 0
  local line key value wanted
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[2]}"; value="${BASH_REMATCH[3]}"
    for wanted in "$@"; do
      [[ "$key" == "$wanted" ]] || continue
      if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value="${BASH_REMATCH[1]}"; fi
      [[ -n "${!key:-}" ]] || export "$key=$value"
    done
  done < "$file"
}

BACKUP_ENV_KEYS=(BACKUP_ENCRYPTION_KEY SUPABASE_DB_URL HEALTHCHECK_DB_URL HEALTHCHECK_FULL_URL
  BACKUP_REMOTE BACKUP_VOLUMES BACKUP_COMPOSE_PROJECT APP_COMMIT RESTORE_VOLUMES)

load_config() {
  BACKUP_ENV_FILE="$(to_posix "${BACKUP_ENV_FILE:-$KIT_DIR/../.env}")"
  load_env_keys "$BACKUP_ENV_FILE" "${BACKUP_ENV_KEYS[@]}"
  DOCKER="${DOCKER_BIN:-docker}"
  RCLONE="${RCLONE_BIN:-rclone}"
  TAR_IMAGE="${BACKUP_TAR_IMAGE:-ubuntu:24.04}"
  BACKUP_REMOTE="${BACKUP_REMOTE:-gdrive:PioBot-Backup}"
  BACKUP_LOCAL_DEST="$(to_posix "${BACKUP_LOCAL_DEST:-}")"
  BACKUP_VOLUME_DIR="$(to_posix "${BACKUP_VOLUME_DIR:-}")"
  BACKUP_VOLUMES="${BACKUP_VOLUMES:-n8n=pioassist_n8n_data 9router=pioassist_9router_data hermes=pioassist_hermes_data caddy=pioassist_caddy_data}"
}

require_key() {
  [[ -n "${BACKUP_ENCRYPTION_KEY:-}" ]] || die "BACKUP_ENCRYPTION_KEY kosong (isi di .env server)"
}

# "kunci=nama_volume" -> kunci dan nama. Tanpa "=", kunci = nama.
spec_key() { printf '%s\n' "${1%%=*}"; }
spec_name() { if [[ "$1" == *=* ]]; then printf '%s\n' "${1#*=}"; else printf '%s\n' "$1"; fi; }

# Argumen --exclude untuk tar dari exclude.txt (satu pola per baris, # = komentar).
exclude_args() {
  local line
  EXCLUDES=(--ignore-case)
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"; line="${line%"${line##*[![:space:]]}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    EXCLUDES+=("--exclude=$line")
  done < "$KIT_DIR/exclude.txt"
}

# gpg simetris (AES256), kunci lewat fd 3, homedir sementara supaya tidak menyentuh keyring
# pengguna dan tidak ada passphrase yang tersimpan di cache agent.
gpg_run() {
  local home rc=0
  home="$(mktemp -d)"; chmod 700 "$home"
  gpg --homedir "$home" --batch --quiet --no-symkey-cache --pinentry-mode loopback \
    --passphrase-fd 3 "$@" 3< <(printf '%s' "$BACKUP_ENCRYPTION_KEY") || rc=$?
  gpgconf --homedir "$home" --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf "$home"
  return "$rc"
}
gpg_encrypt() { gpg_run --symmetric --cipher-algo AES256 --s2k-mode 3 --s2k-digest-algo SHA512 \
  --s2k-count 65011712 --compress-algo none -o "$1"; }
gpg_decrypt() { gpg_run --decrypt "$1"; }

# Tujuan: folder lokal (mode uji, BACKUP_LOCAL_DEST) atau remote rclone (BACKUP_REMOTE).
dest_put() {
  local src="$1" rel="$2"
  if [[ -n "$BACKUP_LOCAL_DEST" ]]; then
    mkdir -p "$BACKUP_LOCAL_DEST/$(dirname "$rel")"
    cp "$src" "$BACKUP_LOCAL_DEST/$rel.part"
    mv -f "$BACKUP_LOCAL_DEST/$rel.part" "$BACKUP_LOCAL_DEST/$rel"
  else
    "$RCLONE" copyto "$src" "$BACKUP_REMOTE/$rel"
  fi
}

# Upload sekali saja: tidak pernah menimpa file yang sudah ada (untuk arsip semester).
dest_put_once() {
  local src="$1" rel="$2"
  if [[ -n "$BACKUP_LOCAL_DEST" ]]; then
    [[ -e "$BACKUP_LOCAL_DEST/$rel" ]] && die "sudah ada, tidak ditimpa: $rel"
    dest_put "$src" "$rel"
  else
    "$RCLONE" copyto --immutable "$src" "$BACKUP_REMOTE/$rel"
  fi
}

# Daftar nama file di folder tujuan (kosong bila folder belum ada).
dest_list() {
  local rel="$1" out rc=0
  if [[ -n "$BACKUP_LOCAL_DEST" ]]; then
    [[ -d "$BACKUP_LOCAL_DEST/$rel" ]] || return 0
    (cd "$BACKUP_LOCAL_DEST/$rel" && for f in *; do [[ -f "$f" ]] && printf '%s\n' "$f"; done; true)
  else
    out="$("$RCLONE" lsf --files-only "$BACKUP_REMOTE/$rel/")" || rc=$?
    ((rc == 0)) && { [[ -n "$out" ]] && printf '%s\n' "$out"; return 0; }
    ((rc == 3)) && return 0   # rclone: directory not found
    die "rclone lsf gagal untuk $rel (kode $rc)"
  fi
}

# Ping healthchecks.io: suffix "" = sukses, "/start", "/fail". URL kosong = tidak dipantau.
# Gagal ping tidak menggagalkan backup.
hc_ping() {
  local url="$1" suffix="$2" body="${3:-}"
  [[ -n "$url" ]] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null --data-raw "$body" "$url$suffix" ||
    log "peringatan: ping healthchecks gagal ($suffix)"
}

dest_get() {
  local rel="$1" out="$2"
  if [[ -n "$BACKUP_LOCAL_DEST" ]]; then
    [[ -f "$BACKUP_LOCAL_DEST/$rel" ]] || die "tidak ada di tujuan lokal: $rel"
    cp "$BACKUP_LOCAL_DEST/$rel" "$out"
  else
    "$RCLONE" copyto "$BACKUP_REMOTE/$rel" "$out"
  fi
}
