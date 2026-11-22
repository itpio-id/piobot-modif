const { verifyAuth } = require("../auth");
const { cookies, unseal } = require("../integrations");

function guestPrefill(req) {
  const value = unseal(cookies(req).pio_guest_prefill);
  if (!value || Number(value.expires_at || 0) <= Date.now()) return null;
  return { name: value.name || "", email: value.email || "" };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Method tidak didukung." });
  const auth = await verifyAuth(req);
  return res.status(200).json({
    authenticated: Boolean(auth),
    role: auth && auth.role || "public",
    email: auth && auth.role === "owner" ? auth.email : null,
    username: ["staff", "demo", "guest"].includes(auth?.role) ? auth.username : null,
    mustChangePassword: Boolean(auth && auth.role === "staff" && auth.force_change),
    guestPrefill: auth ? null : guestPrefill(req)
  });
};
