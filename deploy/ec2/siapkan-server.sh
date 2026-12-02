#!/usr/bin/env bash
# Persiapan server Ubuntu 24.04 untuk kit PioBot (deploy/ec2). Tanpa rahasia.
#
# Dipakai sebagai EC2 "User data" saat membuat server (wizard-setup.sh tahap 3), atau dijalankan lewat SSH:
#   ssh ubuntu@<server> 'sudo bash -s' < deploy/ec2/siapkan-server.sh
# Aman dijalankan berkali-kali. Portabel: jalan juga di VPS Ubuntu lain (spec Q12).
# Log saat user data: /var/log/cloud-init-output.log. Penanda selesai: /var/log/pioassist-bootstrap.done
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive
APP_USER="${APP_USER:-ubuntu}"

timedatectl set-timezone Asia/Jakarta || true

# Swap 2 GB: batas memori container (docker-compose.yml) dihitung dari RAM 4 GB + swap 2 GB.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
fi
swapon --show=NAME --noheadings | grep -qx /swapfile || swapon /swapfile
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab

# Docker + Compose v2 (stack), rclone + gpg + curl (backup/), git (repo di ~/pioassist).
apt-get update
apt-get install -y rclone gnupg curl git unattended-upgrades
# Docker dari Ubuntu hanya bila belum ada. Paket docker.io/docker-compose-v2 bentrok dengan docker-ce dari
# repo Docker (keduanya memiliki file plugin compose), dan apt yang gagal menghentikan script di sini.
if ! docker compose version >/dev/null 2>&1; then
  apt-get install -y docker.io docker-compose-v2
fi
systemctl enable --now docker
usermod -aG docker "$APP_USER"

touch /var/log/pioassist-bootstrap.done
