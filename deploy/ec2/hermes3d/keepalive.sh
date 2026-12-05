#!/usr/bin/env bash
# Keepalive Hermes Office (cron tiap menit + saat boot, sebagai root).
# Tiap menit, bukan tiap 5 menit: dengan jadwal 5 menit, layanan yang mati tepat sesudah
# cron jalan baru pulih ±5 menit + waktu start (diuji: 307 detik), melewati target <= 5 menit.
# Menghidupkan ulang yang mati: tailscaled, adapter, Hermes3D, Cloudflare Tunnel (kalau dipasang),
# dan Funnel 443 -> 127.0.0.1:3000.
# Kunci tidak diubah: tetap dibaca dari /etc/hermes3d/*.env.
set -uo pipefail
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ts() { date '+%F %T'; }
say() { echo "$(ts) $*"; }

# Satu keepalive pada satu waktu.
exec 9>/run/hermes3d-keepalive.lock
flock -n 9 || exit 0

# Pengaman: Hermes3D (3000) dan adapter (18789) hanya boleh listen di loopback.
exposed="$(ss -ltnH 2>/dev/null | awk '{print $4}' | grep -E ':(3000|18789)$' | grep -vE '^(127\.[0-9.]+|\[::1\]):' || true)"
if [ -n "$exposed" ]; then
  say "BAHAYA: port terbuka di luar loopback ($exposed). Hermes3D dan adapter dihentikan."
  systemctl stop hermes3d hermes3d-adapter
  exit 1
fi

ensure_service() {
  if ! systemctl is-active --quiet "$1"; then
    say "$1 mati -> start"
    systemctl start "$1"
  fi
}
ensure_service tailscaled
ensure_service hermes3d-adapter
ensure_service hermes3d
# Cloudflare Tunnel workspace.itpio.id (hanya kalau sudah dipasang, lihat README).
if [ -f /etc/systemd/system/cloudflared-itpio.service ]; then
  ensure_service cloudflared-itpio
fi

# Proses hidup tapi macet?
if ! ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE '^127\.0\.0\.1:18789$'; then
  sleep 5
  ss -ltnH | awk '{print $4}' | grep -qE '^127\.0\.0\.1:18789$' || { say "adapter tidak listen -> restart"; systemctl restart hermes3d-adapter; }
fi
code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3000/login || true)"
if [ "$code" != 200 ]; then
  sleep 10
  code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3000/login || true)"
  [ "$code" = 200 ] || { say "Hermes3D /login -> $code -> restart"; systemctl restart hermes3d; }
fi

# Funnel hanya dinyalakan kalau Tailscale sudah login (Owner), dan selalu ke loopback.
backend_state() { timeout 10 tailscale status --json 2>/dev/null | sed -n 's/^  "BackendState": "\(.*\)",$/\1/p'; }
state="$(backend_state)"
for _ in 1 2 3 4 5 6; do   # tailscaled yang baru start butuh beberapa detik
  [ "$state" = Starting ] || [ "$state" = NoState ] || [ -z "$state" ] || break
  sleep 5
  state="$(backend_state)"
done
if [ "$state" = Running ]; then
  if ! timeout 10 tailscale funnel status 2>/dev/null | grep -q 'http://127.0.0.1:3000'; then
    say "Funnel belum aktif -> nyalakan"
    # timeout: tanpa izin Funnel, perintah ini menunggu Owner tanpa batas.
    timeout 30 tailscale funnel --bg http://127.0.0.1:3000 >/dev/null 2>&1 \
      || say "Funnel gagal dinyalakan (izin Funnel di akun Tailscale? cek: tailscale funnel status)"
  fi
else
  say "Tailscale belum siap (BackendState=${state:-?}); Funnel dilewati"
fi
exit 0
