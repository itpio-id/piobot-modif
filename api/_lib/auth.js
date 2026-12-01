const { cookies, seal, supabaseRequest, unseal } = require("./integrations");

const OWNER_EMAIL = String(process.env.OWNER_EMAIL || "itpio@itpio.id").trim().toLowerCase();

function authSession(req) {
  const jar = cookies(req);
  const session = unseal(jar.pio_auth);
  if (!session || !session.role || Number(session.expires_at || 0) <= Date.now()) return null;
  if (session.role === "owner" && session.email) return session;
  if (session.role === "staff" && session.username) return session;
  if (session.role === "customer" && session.username) return session;
  if (session.role === "demo" && session.username === "demo") return session;
  return null;
}

function getAuth(req) {
  return authSession(req);
}

async function verifyAuth(req) {
  const session = authSession(req);
  if (!session) return null;
  try {
    if (session.role === "owner") return await ownerEnabled(session.email) ? session : null;
    if (session.role === "demo") return session;
    const current = session.role === "customer" ? await customerCredential(session.username) : await staffCredential(session.username);
    if (!current?.active || current.updated_at !== session.credential_updated_at) return null;
    return { ...session, force_change: current.force_change };
  } catch {
    return null;
  }
}

function demoSession(username) {
  return String(username || "").trim().toLowerCase() === "demo" ? { role: "demo", username: "demo" } : null;
}

function setAuth(res, value) {
  const session = { ...value, expires_at: Date.now() + 12 * 60 * 60 * 1000 };
  const cookie = `pio_auth=${encodeURIComponent(seal(session))}; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax`;
  const current = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", current ? [].concat(current, cookie) : cookie);
}

async function requireRole(req, res, roles) {
  const session = await verifyAuth(req);
  if (!session) {
    res.status(401).json({ error: "Masuk ke PioBot terlebih dahulu." });
    return null;
  }
  if (["staff", "customer"].includes(session.role) && session.force_change && roles.includes(session.role)) {
    res.status(403).json({ error: "Buat sandi pribadi sebelum melanjutkan." });
    return null;
  }
  if (!roles.includes(session.role)) {
    res.status(403).json({ error: "Akses ini hanya tersedia untuk pemilik." });
    return null;
  }
  return session;
}

async function ownerEnabled(email) {
  const params = new URLSearchParams({ email: "eq." + String(email).trim().toLowerCase(), active: "eq.true", select: "email", limit: "1" });
  const rows = await supabaseRequest("piobot_owners?" + params);
  return Boolean(rows?.length);
}

function checkerUsername(value) {
  const username = String(value || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username) ? username : "";
}

async function staffCredential(username) {
  if (!checkerUsername(username)) return null;
  const params = new URLSearchParams({ username: "eq." + username, select: "username,password_hash,active,force_change,updated_at", limit: "1" });
  const rows = await supabaseRequest("piobot_checkers?" + params);
  return rows?.[0] || null;
}

async function updateChecker(username, changes, revision) {
  const params = new URLSearchParams({ username: "eq." + username });
  if (revision) params.set("updated_at", "eq." + revision);
  const rows = await supabaseRequest("piobot_checkers?" + params, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(changes)
  });
  return rows?.[0] || null;
}

async function customerCredential(username) {
  if (!checkerUsername(username)) return null;
  const params = new URLSearchParams({ username: "eq." + username, select: "username,display_name,password_hash,active,force_change,updated_at", limit: "1" });
  const rows = await supabaseRequest("piobot_customers?" + params);
  return rows?.[0] || null;
}

async function updateCustomer(username, changes, revision) {
  const params = new URLSearchParams({ username: "eq." + username });
  if (revision) params.set("updated_at", "eq." + revision);
  const rows = await supabaseRequest("piobot_customers?" + params, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(changes)
  });
  return rows?.[0] || null;
}

module.exports = { OWNER_EMAIL, getAuth, verifyAuth, requireRole, setAuth, ownerEnabled, checkerUsername, staffCredential, updateChecker, customerCredential, updateCustomer, demoSession };
