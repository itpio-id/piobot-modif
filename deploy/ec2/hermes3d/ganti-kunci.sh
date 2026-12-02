#!/usr/bin/env bash
# Ganti kunci login Hermes Office. Semua browser yang sudah login otomatis keluar.
#   sudo bash /opt/hermes3d-kit/ganti-kunci.sh
# Kunci baru ditampilkan SEKALI di layar; simpan di password manager.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Jalankan dengan sudo." >&2; exit 1; }
ENV=/etc/hermes3d/hermes3d.env
new="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32)"
[ "${#new}" -ge 24 ] || { echo "Gagal membuat kunci." >&2; exit 1; }
umask 027
tmp="$(mktemp "$ENV.XXXX")"
{
  echo "# Kunci login Hermes Office. Diganti $(date '+%F %T')."
  echo "STUDIO_ACCESS_TOKEN=$new"
} > "$tmp"
chown root:hermes3d "$tmp"
chmod 640 "$tmp"
mv "$tmp" "$ENV"
systemctl restart hermes3d
echo "Kunci baru (simpan di password manager, lalu tutup layar ini):"
echo "$new"
