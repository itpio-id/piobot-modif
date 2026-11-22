const { addCookie, checkState, config, query, redirect, saveStoredGoogleSession, seal, setAuthSession, setSession, error } = require("../integrations");
const { OWNER_EMAIL, ownerEnabled } = require("../auth");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method tidak didukung." });
  const params = query(req);
  if (params.get("error")) return redirect(res, "/?integration=google&status=cancelled");
  if (!checkState(req, res, "google", params.get("state"))) return error(res, 400, "Verifikasi OAuth Google gagal. Coba hubungkan ulang.");
  const connecting = params.get("state").startsWith("connect-");
  const code = params.get("code");
  const cfg = config("google");
  if (!code || cfg.missing.length) return redirect(res, "/?integration=google&status=setup");
  try {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: "authorization_code" })
    });
    const token = await response.json().catch(() => ({}));
    if (!response.ok || !token.access_token) {
      console.error("Google OAuth code exchange failed", response.status);
      return redirect(res, "/?integration=google&status=error");
    }
    const profile = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: `Bearer ${token.access_token}` } });
    if (!profile.ok) return redirect(res, "/?integration=google&status=error");
    const identity = await profile.json();
    const email = String(identity.email || "").trim().toLowerCase();
    if (!email || identity.verified_email !== true) return redirect(res, "/?integration=google&status=error");
    if (!await ownerEnabled(email)) {
      // Email Google yang tidak terdaftar di piobot_owners masuk sebagai tamu; nama & email diisi otomatis.
      const prefill = { name: String(identity.name || "").slice(0, 60), email, expires_at: Date.now() + 15 * 60 * 1000 };
      addCookie(res, "pio_guest_prefill", seal(prefill), { maxAge: 15 * 60 });
      return redirect(res, "/?integration=google&status=guest");
    }

    if (connecting && email !== OWNER_EMAIL) {
      return redirect(res, "/?integration=google&status=workspace-owner-required");
    }
    setAuthSession(res, { role: "owner", email });
    if (connecting) {
      const session = { access_token: token.access_token, refresh_token: token.refresh_token || null, expires_at: Date.now() + Number(token.expires_in || 3600) * 1000, email };
      setSession(res, "google", session);
      await saveStoredGoogleSession(session).catch(storeError => {
        console.error("Google session persistence unavailable", storeError?.status || storeError?.name || "unknown");
      });
    }
    return redirect(res, connecting ? "/?integration=google&status=connected" : "/?integration=google&status=signed-in");
  } catch {
    return redirect(res, "/?integration=google&status=error");
  }
};
