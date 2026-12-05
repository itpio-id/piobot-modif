// Login gabungan itpio.id → PioAssist (spec Revisi 2026-12-03 R3).
// Halaman itpio.id menyerahkan access token Supabase member-nya lewat fragmen URL (#sso=...), halaman PioAssist
// mengirimnya ke sini. Server menanyakan langsung ke server login itpio.id siapa pemiliknya; token tidak disimpan
// dan tidak pernah dicatat di log.
//   - Email Owner aktif (piobot_owners) yang masuk dengan Google → sesi Owner.
//   - Member lain dengan email terverifikasi → akun pelanggan (dibuat otomatis bila belum ada).
// PioChecker tidak lewat jalur ini; mereka tetap memakai username + sandi.
const crypto = require("crypto");
const { checkerUsername, customerCredential, ownerEnabled, setAuth } = require("../auth");
const { supabaseRequest } = require("../integrations");
const rateLimit = require("../rate-limit");

const WINDOW_MS = 15 * 60 * 1000;
const LIMIT = 20;
const RESERVED = /^(?:demo|admin|administrator|owner|root|support|cs|itpio|piobot|piochecker|piocheck|piosales|piostudio|piolearn|pioassist)$/;

function itpioConfig() {
  return {
    url: String(process.env.ITPIO_SUPABASE_URL || "").trim().replace(/\/+$/, ""),
    key: String(process.env.ITPIO_SUPABASE_PUBLISHABLE_KEY || "").trim()
  };
}

// Tanya server login itpio.id: token ini milik siapa? null = token tidak sah / kedaluwarsa.
async function itpioUser(token) {
  const cfg = itpioConfig();
  const response = await fetch(cfg.url + "/auth/v1/user", {
    headers: { apikey: cfg.key, Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(8000)
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw Object.assign(new Error("Server login itpio.id tidak menjawab."), { status: 502 });
  return response.json();
}

function signedInWithGoogle(user) {
  const providers = [].concat(user?.app_metadata?.providers || [], user?.app_metadata?.provider || []);
  const identities = Array.isArray(user?.identities) ? user.identities.map(item => item && item.provider) : [];
  return providers.includes("google") || identities.includes("google");
}

function displayNameOf(user, email) {
  const meta = user?.user_metadata || {};
  const name = String(meta.full_name || meta.name || email.split("@")[0]).trim().replace(/\s+/g, " ");
  return name.slice(0, 100) || "Pelanggan ITPIO";
}

// Username dari bagian depan email, disesuaikan aturan username (3–32 karakter, huruf kecil/angka/._-).
function usernameBase(email) {
  let base = email.split("@")[0].toLowerCase().replace(/[^a-z0-9_.-]/g, "").replace(/^[^a-z0-9]+/, "").slice(0, 26);
  if (base.length < 3) base = (base + "pelanggan").slice(0, 12);
  return RESERVED.test(base) ? base + "-itpio" : base;
}

async function findCustomer(userId, email) {
  const select = "username,display_name,password_hash,active,force_change,updated_at,itpio_user_id";
  const byId = await supabaseRequest("piobot_customers?" + new URLSearchParams({ itpio_user_id: "eq." + userId, select, limit: "1" }));
  if (byId?.[0]) return byId[0];
  const byEmail = await supabaseRequest("piobot_customers?" + new URLSearchParams({ email: "eq." + email, itpio_user_id: "is.null", select, order: "created_at.asc", limit: "1" }));
  const existing = byEmail?.[0];
  if (!existing) return null;
  // Akun lama dengan email yang sama (email sudah diverifikasi itpio.id) disambungkan ke member itpio.id.
  const linked = await supabaseRequest("piobot_customers?" + new URLSearchParams({ username: "eq." + existing.username, itpio_user_id: "is.null" }), {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ itpio_user_id: userId })
  });
  return linked?.[0] || existing;
}

async function createCustomer(userId, email, displayName) {
  const base = usernameBase(email);
  // Sandi acak yang tidak bisa dipakai login sandi; pelanggan ini masuk lewat itpio.id
  // (bila itpio.id mati, Admin bisa mereset sandi lewat tombol reset pelanggan).
  const password_hash = "sso$" + crypto.randomBytes(24).toString("base64url");
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const suffix = attempt === 0 ? "" : "-" + crypto.randomInt(1000, 9999);
    const username = checkerUsername(base.slice(0, 32 - suffix.length) + suffix);
    if (!username) continue;
    try {
      const rows = await supabaseRequest("piobot_customers", {
        method: "POST", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ username, display_name: displayName, email, password_hash, itpio_user_id: userId })
      });
      if (rows?.[0]) return rows[0];
    } catch (error) {
      // 409 = username sudah dipakai (pelanggan lain atau PioChecker): coba dengan akhiran angka.
      if (!(error?.status === 409 || /duplicate|sudah dipakai|already/i.test(String(error?.message)))) throw error;
    }
  }
  throw Object.assign(new Error("Akun pelanggan belum dapat dibuat. Coba lagi."), { status: 503 });
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method tidak didukung." });
  const cfg = itpioConfig();
  if (!/^https:\/\//.test(cfg.url) || !cfg.key) return res.status(503).json({ error: "Login lewat itpio.id belum disetel di server. Masuk dengan akun PioAssist." });
  if (await rateLimit.isLimited(`sso:${rateLimit.clientIp(req)}`, { limit: LIMIT, windowMs: WINDOW_MS })) {
    return res.status(429).json({ error: "Terlalu banyak percobaan masuk. Coba lagi 15 menit." });
  }
  const token = String(req.body?.token || "");
  if (!token || token.length > 4096 || !/^[A-Za-z0-9._-]+$/.test(token)) return res.status(400).json({ error: "Data login itpio.id tidak valid." });
  try {
    const user = await itpioUser(token);
    const email = String(user?.email || "").trim().toLowerCase();
    const userId = String(user?.id || "");
    if (!user || !email || !userId || !user.email_confirmed_at) {
      return res.status(401).json({ error: "Sesi itpio.id sudah habis. Masuk lagi di itpio.id, atau masuk langsung di PioAssist." });
    }
    if (await ownerEnabled(email)) {
      // Email Owner hanya diterima bila masuk dengan Google; tidak pernah dijadikan akun pelanggan.
      if (!signedInWithGoogle(user)) return res.status(403).json({ error: "Owner masuk lewat tombol Google, ya." });
      setAuth(res, { role: "owner", email });
      return res.status(200).json({ ok: true, role: "owner", next: "/" });
    }
    const displayName = displayNameOf(user, email);
    let account = await findCustomer(userId, email);
    if (!account) account = await createCustomer(userId, email, displayName);
    if (!account.active) return res.status(403).json({ error: "Akun pelangganmu sedang dinonaktifkan. Hubungi ITPIO." });
    const current = await customerCredential(account.username) || account;
    setAuth(res, {
      role: "customer",
      username: current.username,
      display_name: current.display_name,
      force_change: false,
      credential_updated_at: current.updated_at
    });
    return res.status(200).json({ ok: true, role: "customer", displayName: current.display_name, next: "/bantuan" });
  } catch (error) {
    console.error("itpio.id sign-in failed", error?.status || error?.name || "unknown");
    return res.status(error?.status === 502 ? 502 : 503).json({ error: "Login lewat itpio.id sedang bermasalah. Masuk langsung di PioAssist." });
  }
};
