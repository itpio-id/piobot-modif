const { verifyAuth } = require("../auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Method tidak didukung." });
  const auth = await verifyAuth(req);
  return res.status(200).json({
    authenticated: Boolean(auth),
    role: auth && auth.role || "public",
    email: auth && auth.role === "owner" ? auth.email : null,
    username: ["staff", "customer", "demo"].includes(auth?.role) ? auth.username : null,
    displayName: auth?.role === "customer" ? auth.display_name || null : null,
    mustChangePassword: Boolean(auth && ["staff", "customer"].includes(auth.role) && auth.force_change)
  });
};
