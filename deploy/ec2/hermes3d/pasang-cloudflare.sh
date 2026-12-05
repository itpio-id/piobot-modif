#!/usr/bin/env bash
# Alamat workspace.itpio.id lewat Cloudflare Tunnel (tanpa port terbuka; tetap ke 127.0.0.1:3000).
#
#   sudo bash /opt/hermes3d-kit/pasang-cloudflare.sh
#
# Aman diulang. Pertama kali: script menampilkan link login Cloudflare; Owner membukanya,
# memilih itpio.id, Authorize. Pengaman kode email (Cloudflare Access, aplikasi `itpioworkspace`)
# diatur Owner di dashboard Zero Trust SEBELUM DNS diarahkan; lihat README.md.
set -euo pipefail
HOSTNAME_PUBLIK="${HOSTNAME_PUBLIK:-workspace.itpio.id}"
TUNNEL="${TUNNEL:-itpio-workspace}"
ETC=/etc/cloudflared
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Jalankan dengan sudo." >&2; exit 1; }

if ! command -v cloudflared >/dev/null; then
  install -d -m 755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
  chmod 644 /usr/share/keyrings/cloudflare-main.gpg
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" \
    > /etc/apt/sources.list.d/cloudflared.list
  apt-get update -qq
  apt-get install -y -qq cloudflared
fi
id cloudflared >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin cloudflared
install -d -o root -g cloudflared -m 750 "$ETC"

if [ ! -s "$ETC/cert.pem" ]; then
  [ -s /root/.cloudflared/cert.pem ] || cloudflared tunnel login   # menampilkan link untuk Owner
  install -o root -g cloudflared -m 640 /root/.cloudflared/cert.pem "$ETC/cert.pem"
fi
CF=(cloudflared --origincert "$ETC/cert.pem")
if [ ! -s "$ETC/$TUNNEL.json" ]; then
  "${CF[@]}" tunnel create --credentials-file "$ETC/$TUNNEL.json" "$TUNNEL" | grep -vi secret
fi
chown root:cloudflared "$ETC/$TUNNEL.json"; chmod 640 "$ETC/$TUNNEL.json"
TID="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["TunnelID"])' "$ETC/$TUNNEL.json")"
cat > "$ETC/config.yml" <<EOF
tunnel: $TID
credentials-file: $ETC/$TUNNEL.json
no-autoupdate: true
metrics: 127.0.0.1:20241
ingress:
  - hostname: $HOSTNAME_PUBLIK
    service: http://127.0.0.1:3000
  - service: http_status:404
EOF
chown root:cloudflared "$ETC/config.yml"; chmod 640 "$ETC/config.yml"
cloudflared tunnel --config "$ETC/config.yml" ingress validate

install -m 644 "$HERE/cloudflared-itpio.service" /etc/systemd/system/cloudflared-itpio.service
systemctl daemon-reload
systemctl enable --quiet cloudflared-itpio
systemctl restart cloudflared-itpio

if [ "${ARAHKAN_DNS:-0}" = 1 ]; then
  "${CF[@]}" tunnel route dns "$TUNNEL" "$HOSTNAME_PUBLIK"
else
  echo "Tunnel jalan. DNS belum diarahkan: pastikan aplikasi Cloudflare Access untuk $HOSTNAME_PUBLIK sudah ada,"
  echo "lalu jalankan ulang dengan ARAHKAN_DNS=1."
fi
