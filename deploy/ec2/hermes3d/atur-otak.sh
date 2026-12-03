#!/usr/bin/env bash
# Otak per agent Hermes Office + skill produksi media. Aman diulang.
#
#   sudo bash /opt/hermes3d-kit/atur-otak.sh                       # pakai KIE_API_KEY yang sudah ada
#   KIE_API_KEY=... sudo -E bash /opt/hermes3d-kit/atur-otak.sh    # ganti / isi kunci KIE
#
# Yang dilakukan (container Hermes, volume /opt/data):
#   1. cadangkan config.yaml dan .env (*.bak-atur-otak-<waktu>)
#   2. atur-otak.py: provider `kie` + model_routes pio-opus / pio-deepseek / pio-gemini / pio-gpt
#   3. pasang skill pio-media (carousel GPT Image 2.6, video Omni Flash 1.2, logo ITPIO asli)
#   4. restart container Hermes (±15 detik; chat PioAssist / n8n jeda sebentar) lalu cek /v1/models
set -euo pipefail

C="${HERMES_CONTAINER:-pioassist-hermes-agent-1}"
KIT="$(cd "$(dirname "$0")" && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"
SKILL_DIR=/opt/data/skills/media/pio-media

[ "$(id -u)" -eq 0 ] || { echo "Jalankan dengan sudo." >&2; exit 1; }
docker inspect "$C" >/dev/null

echo "== cadangan"
docker exec -u hermes "$C" cp -p /opt/data/config.yaml "/opt/data/config.yaml.bak-atur-otak-$STAMP"
docker exec -u hermes "$C" cp -p /opt/data/.env "/opt/data/.env.bak-atur-otak-$STAMP"

echo "== config + .env"
docker cp "$KIT/atur-otak.py" "$C:/tmp/atur-otak.py"
printf '%s' "${KIE_API_KEY:-}" | docker exec -i -u hermes "$C" python3 /tmp/atur-otak.py
docker exec -u 0 "$C" rm -f /tmp/atur-otak.py

echo "== skill pio-media"
docker exec -u 0 "$C" rm -rf "$SKILL_DIR"
docker cp "$KIT/pio-media" "$C:$SKILL_DIR"
docker exec -u 0 "$C" chown -R hermes:hermes "$SKILL_DIR"
docker exec -u 0 "$C" chmod 755 "$SKILL_DIR/scripts/kie_media.py"

echo "== restart Hermes"
docker restart "$C" >/dev/null
sleep 5
for _ in $(seq 1 30); do
  # Kunci API dibaca di dalam container, tidak lewat baris perintah.
  if MODELS="$(docker exec "$C" sh -c 'K=$(grep -E "^API_SERVER_KEY=" /opt/data/.env | cut -d= -f2- | tr -d "\"'"'"'"); curl -fsS -m 5 -H "Authorization: Bearer $K" http://127.0.0.1:8642/v1/models' 2>/dev/null)"; then
    for m in pio-opus pio-deepseek pio-gemini pio-gpt; do
      grep -q "\"$m\"" <<<"$MODELS" || { echo "GAGAL: $m tidak ada di /v1/models" >&2; exit 1; }
    done
    echo "OK: pio-opus, pio-deepseek, pio-gemini, pio-gpt aktif"
    exit 0
  fi
  sleep 2
done
echo "GAGAL: API Hermes belum menjawab setelah 60 detik. Cek: docker logs --tail 50 $C" >&2
exit 1
