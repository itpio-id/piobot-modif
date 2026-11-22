const crypto = require("crypto");
const { checkerUsername, demoSession, setAuth, staffCredential, updateChecker, verifyAuth } = require("../auth");
const { supabaseRequest } = require("../integrations");

const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const LIMIT = 8;

function limited(req) {
  const forwarded = req.headers["x-forwarded-for"] || "unknown";
  const ip = String(Array.isArray(forwarded) ? forwarded[0] : forwarded).split(",")[0].trim().slice(0, 80);
  const now = Date.now();
  const entry = attempts.get(ip);
  if (!entry || now - entry.startedAt >= WINDOW_MS) attempts.set(ip, { startedAt: now, count: 1 });
  else entry.count += 1;
  for (const [key, value] of attempts) if (now - value.startedAt >= WINDOW_MS) attempts.delete(key);
  return (attempts.get(ip)?.count || 0) > LIMIT;
}

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("base64url");
    crypto.pbkdf2(password, salt, 310000, 32, "sha256", (err, derived) => {
      if (err) return reject(err);
      resolve(`pbkdf2$310000$${salt}$${derived.toString("base64url")}`);
    });
  });
}

async function verifyPassword(password, encoded) {
  const [method, roundsText, salt, expectedText] = String(encoded || "").split("$");
  if (method !== "pbkdf2" || !salt || !expectedText) return false;
  const rounds = Math.min(Math.max(Number(roundsText) || 0, 100000), 600000);
  const expected = Buffer.from(expectedText, "base64url");
  return new Promise((resolve, reject) => crypto.pbkdf2(password, salt, rounds, expected.length, "sha256", (err, actual) => {
    if (err) return reject(err);
    resolve(actual.length === expected.length && crypto.timingSafeEqual(actual, expected));
  }));
}

function generateActivationCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  let code = "";
  for (let index = 0; index < 8; index += 1) code += alphabet[crypto.randomInt(alphabet.length)];
  return code;
}

function signIn(res, checker) {
  setAuth(res, {
    role: "staff",
    username: checker.username,
    force_change: checker.force_change,
    credential_updated_at: checker.updated_at
  });
  return res.status(200).json({ ok: true, role: "staff", mustChangePassword: checker.force_change });
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method tidak didukung." });
  const body = req.body || {};
  const action = String(body.action || "login");
  try {
    if (action === "logout") {
      res.setHeader("Set-Cookie", [
        "pio_auth=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
        "pio_google=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"
      ]);
      return res.status(200).json({ ok: true });
    }
    const username = checkerUsername(body.username);
    if (action === "demo") {
      const demo = demoSession(body.username);
      if (!demo) return res.status(400).json({ error: "Gunakan username demo untuk membuka mode demo." });
      setAuth(res, demo);
      return res.status(200).json({ ok: true, role: "demo" });
    }
    if (action === "login") {
      if (limited(req)) return res.status(429).json({ error: "Terlalu banyak percobaan masuk. Coba lagi 15 menit." });
      const password = String(body.password || "");
      if (!username || !password || password.length > 128) return res.status(400).json({ error: "Isi username dan sandi PioChecker." });
      const credential = await staffCredential(username);
      if (!credential?.active || !await verifyPassword(password, credential.password_hash)) {
        return res.status(401).json({ error: "Username atau sandi tidak valid, atau akun nonaktif." });
      }
      return signIn(res, credential);
    }
    const current = await verifyAuth(req);
    if (action === "change-password") {
      if (current?.role !== "staff") return res.status(403).json({ error: "Login PioChecker terlebih dahulu." });
      const credential = await staffCredential(current.username);
      if (!credential || (!current.force_change && !await verifyPassword(String(body.oldPassword || ""), credential.password_hash))) {
        return res.status(401).json({ error: "Sandi saat ini tidak cocok." });
      }
      const password = String(body.newPassword || "");
      if (password.length < 12 || password.length > 128) return res.status(400).json({ error: "Kata sandi baru harus 12–128 karakter." });
      if (await verifyPassword(password, credential.password_hash)) return res.status(400).json({ error: "Pilih sandi yang berbeda." });
      const updated = await updateChecker(current.username, { password_hash: await hashPassword(password), force_change: false }, current.credential_updated_at);
      if (!updated) return res.status(409).json({ error: "Akun berubah. Masuk kembali." });
      return signIn(res, updated);
    }
    if (current?.role !== "owner") return res.status(403).json({ error: "Hanya Owner yang dapat mengelola PioChecker." });
    if (action === "list") {
      const [checkers, history] = await Promise.all([
        supabaseRequest("piobot_checkers?select=username,display_name,active,created_at&order=created_at.asc"),
        supabaseRequest("piobot_checker_history?select=username,active,changed_at&order=id.desc&limit=100")
      ]);
      return res.status(200).json({ checkers, history });
    }
    if (!username) return res.status(400).json({ error: "Username harus 3–32 karakter. Gunakan huruf, angka, titik, garis bawah, atau tanda hubung." });
    if (action === "create") {
      const displayName = String(body.displayName || "").trim();
      if (!displayName || displayName.length > 100) return res.status(400).json({ error: "Masukkan nama PioChecker (maksimal 100 karakter)." });
      const activationCode = generateActivationCode();
      await supabaseRequest("piobot_checkers", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ username, display_name: displayName, password_hash: await hashPassword(activationCode) })
      });
      return res.status(201).json({ ok: true, activationCode });
    }
    if (action === "set-active") {
      if (typeof body.active !== "boolean") return res.status(400).json({ error: "Status akun tidak valid." });
      const updated = await updateChecker(username, { active: body.active });
      return updated ? res.status(200).json({ ok: true }) : res.status(404).json({ error: "Akun PioChecker tidak ditemukan." });
    }
    if (action === "reset") {
      const activationCode = generateActivationCode();
      const updated = await updateChecker(username, { password_hash: await hashPassword(activationCode), force_change: true });
      return updated ? res.status(200).json({ ok: true, activationCode }) : res.status(404).json({ error: "Akun PioChecker tidak ditemukan." });
    }
    return res.status(400).json({ error: "Aksi autentikasi tidak dikenal." });
  } catch (error) {
    if (error?.status === 409) return res.status(409).json({ error: "Username sudah digunakan, termasuk oleh akun nonaktif. Pilih username baru." });
    console.error("PioChecker authentication unavailable", error?.status || error?.name || "unknown");
    return res.status(503).json({ error: "Akses PioChecker sementara tidak dapat diproses." });
  }
};
