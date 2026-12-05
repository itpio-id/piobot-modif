const { config, error, query, startState } = require("../integrations");
const { publicUrl } = require("../public-url");
const { OWNER_EMAIL, verifyAuth } = require("../auth");
const appTicket = require("./app-ticket");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method tidak didukung." });
  const cfg = config("google");
  if (cfg.missing.length) return error(res, 503, `Lengkapi environment Vercel: ${cfg.missing.join(", ")}.`);
  res.setHeader("Cache-Control", "no-store");
  const app = new URL(publicUrl());
  const connecting = query(req).get("connect") === "1";
  // Dari aplikasi HP: tiket singkat menggantikan cookie login web (lihat app-ticket.js).
  const ticket = connecting ? String(query(req).get("ticket") || "") : "";
  // Vercel forwards the registered Google callback to the public app.
  // Start OAuth there so the browser sends the state cookie after forwarding.
  if (String(req.headers.host || "").toLowerCase() !== app.host.toLowerCase()) {
    res.statusCode = 302;
    res.setHeader("Location", new URL(connecting ? "/api/google/auth?connect=1" + (ticket ? "&ticket=" + encodeURIComponent(ticket) : "") : "/api/google/auth", app.origin).href);
    return res.end();
  }
  const fromApp = ticket ? appTicket.verify(ticket) : null;
  const owner = connecting ? (fromApp ? { role: "owner", email: fromApp.email } : await verifyAuth(req)) : null;
  if (connecting && (owner?.role !== "owner" || owner.email !== OWNER_EMAIL)) {
    return error(res, 403, "Masuk dengan akun Google utama workspace untuk menghubungkan Calendar dan Drive.");
  }
  const state = startState(res, "google", connecting ? "connect-" : "");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: connecting
      ? "openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file"
      : "openid email",
    prompt: connecting ? "consent" : "select_account",
    ...(connecting ? { access_type: "offline", include_granted_scopes: "true", login_hint: OWNER_EMAIL } : {}),
    state
  }).toString();
  res.statusCode = 302;
  res.setHeader("Location", url.toString());
  return res.end();
};
