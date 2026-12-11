#!/usr/bin/env bash
# Pasang ulang workflow PioBot (Router Tiket + PSPost tgl 28 + Riset Tren Senin + Autopilot + Ajukan ACC + Kegiatan Agen) di n8n server, menunjuk Supabase REST.
# Volume n8n dari laptop masih berisi versi yang menunjuk database lokal (http://piobot-rest:3000);
# script ini menimpanya (id workflow sama) lalu me-restart n8n supaya webhook aktif.
#
#   cd deploy/ec2 && ./n8n-workflows.sh
#
# Dibaca dari .env (tanpa dieksekusi): SUPABASE_URL dan SUPABASE_PUBLISHABLE_KEY (kunci publishable, bukan
# service_role: n8n hanya boleh memanggil RPC piobot_agent_* dengan header x-piobot-agent-secret).
# Secret agen tetap di credential n8n pbAgentSecret001 yang ikut pindah bersama volume.
# Override (uji laptop): PIOBOT_REST_URL, PIOBOT_REST_APIKEY. Compose memakai COMPOSE_FILE/COMPOSE_PROJECT_NAME
# bila diisi.
set -euo pipefail

KIT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$KIT_DIR/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$KIT_DIR/.env}"

die() { echo "[n8n-workflows] $*" >&2; exit 1; }

read_env() {
  [[ -f "$ENV_FILE" ]] || return 0
  grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -E "s/^['\"]//; s/['\"]\$//"
}

SUPABASE_URL="${SUPABASE_URL:-$(read_env SUPABASE_URL)}"
SUPABASE_PUBLISHABLE_KEY="${SUPABASE_PUBLISHABLE_KEY:-$(read_env SUPABASE_PUBLISHABLE_KEY)}"
export PIOBOT_REST_URL="${PIOBOT_REST_URL:-${SUPABASE_URL%/}/rest/v1}"
export PIOBOT_REST_APIKEY="${PIOBOT_REST_APIKEY:-$SUPABASE_PUBLISHABLE_KEY}"
[[ "$PIOBOT_REST_URL" != "/rest/v1" ]] || die "SUPABASE_URL kosong di $ENV_FILE"
[[ -n "$PIOBOT_REST_APIKEY" ]] || die "SUPABASE_PUBLISHABLE_KEY kosong di $ENV_FILE"

cd "$KIT_DIR"
OUT=/tmp/piobot-workflows
echo "[n8n-workflows] membangun workflow untuk ${PIOBOT_REST_URL%%/rest/v1*} ..."
docker compose exec -T -e PIOBOT_REST_URL -e PIOBOT_REST_APIKEY n8n \
  node - --out "$OUT" < "$REPO_DIR/docker/n8n/build-workflows.cjs" >/dev/null
docker compose exec -T n8n n8n import:workflow --separate --input="$OUT"
for id in pbRouterTiket001 pbPSPostCron0001 pbPSTrenMinggu01 pbAutopilot00001 pbAccSubmit00001 pbKegiatan000001; do
  docker compose exec -T n8n n8n publish:workflow --id="$id"
done
# Workflow error bersama (Error Trigger): dipakai lewat settings.errorWorkflow workflow lain. Versi n8n yang tidak
# mau mem-publish workflow tanpa pemicu aktif tetap memakainya, jadi kegagalan publish di sini tidak menghentikan script.
docker compose exec -T n8n n8n publish:workflow --id=pbErrorAlert0001 || echo "[n8n-workflows] pbErrorAlert0001 tidak di-publish (tidak apa-apa untuk Error Trigger)"
docker compose exec -T n8n rm -rf "$OUT"
docker compose restart n8n
echo "[n8n-workflows] selesai: Router Tiket (PioLearn 3 tahap), PSPost, Riset Tren, Autopilot, Ajukan ACC, Kegiatan Agen, dan Alert Workflow Gagal menunjuk Supabase, n8n di-restart."
