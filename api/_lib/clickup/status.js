// Status koneksi ClickUp yang sama untuk web (/api/integrations) dan aplikasi HP (/api/app/integrations).
// Dengan CLICKUP_API_TOKEN, koneksi milik server (tidak bisa diputus dari aplikasi); tanpa itu, sesi OAuth di cookie web.
const { config, getSession } = require("../integrations");

async function clickupStatus(req) {
  const cfg = config("clickup");
  const session = req ? getSession(req, "clickup") : null;
  if (!cfg.apiToken) return { configured: cfg.missing.length === 0, connected: Boolean(session), user: session && session.username || null, viaServerToken: false, disconnectable: true };
  try {
    const response = await fetch("https://api.clickup.com/api/v2/team", { headers: { Authorization: cfg.apiToken } });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return { configured: true, connected: true, user: data.user && (data.user.username || data.user.email) || null, viaServerToken: true, disconnectable: false };
  } catch {}
  return { configured: true, connected: false, user: null, viaServerToken: true, disconnectable: false };
}

module.exports = { clickupStatus };
