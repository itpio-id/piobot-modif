#!/usr/bin/env bash
# Pasang (atau pasang ulang) Hermes Office = Hermes3D + login, di server EC2 PioBot.
#
#   sudo bash /opt/hermes3d-kit/pasang-ulang.sh      (salinan kit ini di server, milik root)
#
# Aman diulang. Yang dilakukan:
#   1. user sistem `hermes3d` + folder /opt/hermes3d (kode di /opt/hermes3d/app)
#   2. Hermes3D di commit yang dikunci (HERMES3D_COMMIT) + login.patch + team.patch (tim-pio.json)
#      + workspace.patch (kantor ITPIOworkspace) + itpio-logo.png (logo ITPIO asli, tidak digambar ulang)
#   3. npm ci --ignore-scripts, next -> HERMES3D_NEXT_VERSION, npm audit fix (tanpa --force), build;
#      build gagal = rollback ke lockfile asli repo
#   4. kunci di /etc/hermes3d/ (tidak pernah ditimpa kalau sudah ada)
#   5. layanan systemd hermes3d + hermes3d-adapter (hanya 127.0.0.1)
#   6. Tailscale (pkgs.tailscale.com) mode userspace, hostname hermes-office
#   7. keepalive: cron tiap menit + saat boot (pulih <= 5 menit setelah semua proses mati)
# Login Tailscale dan Funnel TIDAK dinyalakan di sini (butuh Owner); lihat README.md.
set -euo pipefail

HERMES3D_REPO="${HERMES3D_REPO:-https://github.com/iamlukethedev/Hermes3D.git}"
HERMES3D_COMMIT="${HERMES3D_COMMIT:-beb76292747b816ef317aa6f9a3992e0014f81d9}"
# Commit di atas mengunci next 16.1.7 (rentan: GHSA-c4j6-fc7j-m34r dkk.). 16.4.6 = versi 16 yang sudah ditambal;
# sekaligus membawa postcss dan sharp yang aman. Hasil npm audit: 0 kerentanan (2 Des 2026).
HERMES3D_NEXT_VERSION="${HERMES3D_NEXT_VERSION:-16.4.6}"
BASE=/opt/hermes3d
APP="$BASE/app"
ETC=/etc/hermes3d
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# API Hermes PioBot: alamat tetap container hermes-agent di jaringan Docker internal (lihat docker-compose.yml).
HERMES_API_URL="${HERMES_API_URL:-http://172.30.10.12:8642}"
HERMES_CONTAINER="${HERMES_CONTAINER:-pioassist-hermes-agent-1}"

log() { printf '\n== %s\n' "$*"; }
[ "$(id -u)" = 0 ] || { echo "Jalankan dengan sudo." >&2; exit 1; }
command -v node >/dev/null || { echo "Node.js belum terpasang (butuh >= 20)." >&2; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' \
  || { echo "Node.js harus versi 20 atau lebih baru." >&2; exit 1; }

as_app() { sudo -u hermes3d -H env HOME="$BASE/home" NEXT_TELEMETRY_DISABLED=1 "$@"; }

log "1. user dan folder"
id hermes3d >/dev/null 2>&1 \
  || useradd --system --home-dir "$BASE/home" --create-home --shell /usr/sbin/nologin hermes3d
install -d -o hermes3d -g hermes3d -m 750 "$BASE" "$BASE/home" "$BASE/home/.hermes" "$BASE/home/.hermes/hermes3d"

log "2. kode Hermes3D @ ${HERMES3D_COMMIT:0:12} + login.patch"
[ -d "$APP/.git" ] || as_app git clone --quiet "$HERMES3D_REPO" "$APP"
cd "$APP"
as_app git fetch --quiet origin
as_app git reset --quiet --hard "$HERMES3D_COMMIT"
as_app git clean -fdq -e node_modules -e .next
as_app git apply --whitespace=nowarn "$HERE/login.patch"
as_app git apply --whitespace=nowarn "$HERE/team.patch"
as_app git apply --whitespace=nowarn "$HERE/workspace.patch"
install -d -o hermes3d -g hermes3d -m 755 "$APP/public/office-assets"
install -o hermes3d -g hermes3d -m 644 "$HERE/itpio-logo.png" "$APP/public/office-assets/itpio-logo.png"
# Ikon tab: Hermes3D membawa favicon.ico bawaan create-next-app (segitiga Vercel). Ganti dengan logo ITPIO
# (dibuat dari itpio-logo.png, tidak digambar ulang). Next.js App Router memakai file ini otomatis.
for f in favicon.ico icon.png apple-icon.png; do
  install -o hermes3d -g hermes3d -m 644 "$HERE/$f" "$APP/src/app/$f"
done
echo "commit: $(as_app git rev-parse HEAD)"

log "3. paket + audit + build"
as_app npm ci --ignore-scripts --no-audit --no-fund
cp package.json "$BASE/package.json.sebelum-audit"
cp package-lock.json "$BASE/package-lock.json.sebelum-audit"
as_app npm install --ignore-scripts --no-audit --no-fund --save-exact "next@$HERMES3D_NEXT_VERSION"
as_app npm audit fix --ignore-scripts --no-fund || echo "(npm audit fix melapor masalah yang butuh --force; dilewati)"
if ! as_app npm run build; then
  echo "Build gagal setelah npm audit fix: rollback ke lockfile asli." >&2
  cp "$BASE/package.json.sebelum-audit" package.json
  cp "$BASE/package-lock.json.sebelum-audit" package-lock.json
  chown hermes3d:hermes3d package.json package-lock.json
  as_app npm ci --ignore-scripts --no-audit --no-fund
  as_app npm run build
fi

log "4. kunci (dibuat sekali, tidak ditimpa)"
install -d -o root -g hermes3d -m 750 "$ETC"
if [ ! -s "$ETC/hermes3d.env" ]; then
  (umask 027
  {
    echo "# Kunci login Hermes Office. Ganti dengan: sudo bash $HERE/ganti-kunci.sh"
    echo "STUDIO_ACCESS_TOKEN=$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32)"
  } > "$ETC/hermes3d.env")
  echo "kunci login baru dibuat (lihat: sudo cat $ETC/hermes3d.env)"
fi
if [ ! -s "$ETC/adapter.env" ]; then
  key="$(docker exec "$HERMES_CONTAINER" sh -c 'grep "^API_SERVER_KEY=" /opt/data/.env | cut -d= -f2-')"
  [ "${#key}" -ge 16 ] || { echo "API_SERVER_KEY Hermes tidak ditemukan di container $HERMES_CONTAINER." >&2; exit 1; }
  (umask 027
  printf '# Kunci API Hermes PioBot; hanya dipakai adapter di server, tidak pernah ke browser.\nHERMES_API_KEY=%s\n' "$key" > "$ETC/adapter.env")
  unset key
fi
# Secret webhook n8n untuk mencatat kegiatan agen (sama dengan cron Hermes). Tanpa ini laporan per agen kosong.
if ! grep -q '^PIOBOT_N8N_WEBHOOK_SECRET=' "$ETC/adapter.env"; then
  hook="$(docker exec "$HERMES_CONTAINER" sh -c 'grep "^PIOBOT_N8N_WEBHOOK_SECRET=" /opt/data/.env | cut -d= -f2-')"
  if [ "${#hook}" -ge 16 ]; then
    printf 'PIOBOT_N8N_WEBHOOK_SECRET=%s\n' "$hook" >> "$ETC/adapter.env"
  else
    echo "PERINGATAN: PIOBOT_N8N_WEBHOOK_SECRET tidak ada di container $HERMES_CONTAINER; kegiatan agen tidak tercatat." >&2
  fi
  unset hook
fi
chown root:hermes3d "$ETC"/*.env
chmod 640 "$ETC"/*.env

# Proxy Studio -> adapter lokal. Adapter tidak butuh token (hanya 127.0.0.1).
cat > "$BASE/home/.hermes/hermes3d/settings.json" <<'JSON'
{ "gateway": { "url": "ws://127.0.0.1:18789", "token": "", "adapterType": "hermes" } }
JSON
chown hermes3d:hermes3d "$BASE/home/.hermes/hermes3d/settings.json"
# Struktur tim (PioBot -> kepala divisi -> staf). Milik root supaya tidak bisa diubah dari kantor.
install -o root -g hermes3d -m 640 "$HERE/tim-pio.json" "$ETC/tim-pio.json"

log "5. layanan systemd"
install -m 644 "$HERE/hermes3d-adapter.service" /etc/systemd/system/hermes3d-adapter.service
install -m 644 "$HERE/hermes3d.service" /etc/systemd/system/hermes3d.service
systemctl daemon-reload
systemctl enable --quiet hermes3d-adapter hermes3d
systemctl restart hermes3d-adapter hermes3d

log "6. Tailscale (userspace, hermes-office)"
if ! command -v tailscale >/dev/null; then
  . /etc/os-release
  curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/${VERSION_CODENAME}.noarmor.gpg" \
    -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/${VERSION_CODENAME}.tailscale-keyring.list" \
    -o /etc/apt/sources.list.d/tailscale.list
  # apt membaca keyring sebagai user _apt: wajib bisa dibaca semua.
  chmod 644 /usr/share/keyrings/tailscale-archive-keyring.gpg /etc/apt/sources.list.d/tailscale.list
  apt-get update -qq
  apt-get install -y -qq tailscale
fi
if ! grep -q 'userspace-networking' /etc/default/tailscaled 2>/dev/null; then
  sed -i 's/^FLAGS=.*/FLAGS="--tun=userspace-networking"/' /etc/default/tailscaled
  grep -q '^FLAGS=' /etc/default/tailscaled || echo 'FLAGS="--tun=userspace-networking"' >> /etc/default/tailscaled
fi
systemctl enable --quiet tailscaled
systemctl restart tailscaled

log "7. keepalive"
install -m 755 "$HERE/keepalive.sh" /usr/local/sbin/hermes3d-keepalive
cat > /etc/cron.d/hermes3d-keepalive <<'CRON'
# Hermes Office: hidupkan ulang Hermes3D, adapter, Tailscale, dan Funnel bila mati.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
* * * * * root /usr/local/sbin/hermes3d-keepalive >> /var/log/hermes3d-keepalive.log 2>&1
@reboot root sleep 60; /usr/local/sbin/hermes3d-keepalive >> /var/log/hermes3d-keepalive.log 2>&1
CRON
chmod 644 /etc/cron.d/hermes3d-keepalive

sleep 8
/usr/local/sbin/hermes3d-keepalive || true
log "Selesai. Kalau Tailscale belum login: sudo tailscale up --hostname=hermes-office"
