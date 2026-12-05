const crypto = require("crypto");
const {
  checkerUsername, customerCredential, demoSession, setAuth, staffCredential,
  updateChecker, updateCustomer, verifyAuth
} = require("../auth");
const { supabaseRequest } = require("../integrations");
const rateLimit = require("../rate-limit");

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LIMIT = 8;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const REGISTER_LIMIT = 5;
const LOGIN_FAILED = "Username atau sandi salah.";
// Username yang tidak boleh dipakai pelanggan supaya tidak menyaru sebagai tim ITPIO.
const RESERVED_USERNAMES = /^(?:demo|admin|administrator|owner|root|support|cs|itpio|piobot|piochecker|piocheck|piosales|piostudio|piolearn|pioassist)$/;

function loginLimited(req) {
  return rateLimit.isLimited(`login:${rateLimit.clientIp(req)}`, { limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS });
}

function registerLimited(req) {
  return rateLimit.isLimited(`register:${rateLimit.clientIp(req)}`, { limit: REGISTER_LIMIT, windowMs: REGISTER_WINDOW_MS });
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

// Hash pengganti untuk username yang tidak ada, supaya waktu respons login sama dengan sandi salah.
let dummyHash = null;
function dummyPasswordHash() {
  if (!dummyHash) dummyHash = hashPassword(crypto.randomBytes(18).toString("base64url"));
  return dummyHash;
}

function generateActivationCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  let code = "";
  for (let index = 0; index < 8; index += 1) code += alphabet[crypto.randomInt(alphabet.length)];
  return code;
}

// 08xx / +62xx / 8xx → 62xx. Mengembalikan "" bila bukan nomor Indonesia yang masuk akal.
function normalizeWhatsapp(value) {
  let digits = String(value || "").replace(/[^\d]/g, "");
  if (digits.startsWith("0")) digits = "62" + digits.slice(1);
  else if (digits.startsWith("8")) digits = "62" + digits;
  return /^62\d{8,13}$/.test(digits) ? digits : "";
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return email.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : "";
}

function signIn(res, role, account) {
  setAuth(res, {
    role,
    username: account.username,
    ...(role === "customer" ? { display_name: account.display_name } : {}),
    force_change: account.force_change,
    credential_updated_at: account.updated_at
  });
  return res.status(200).json({ ok: true, role, mustChangePassword: Boolean(account.force_change) });
}

async function login(req, res, body, username) {
  if (await loginLimited(req)) return res.status(429).json({ error: "Terlalu banyak percobaan masuk. Coba lagi 15 menit." });
  const password = String(body.password || "");
  if (!username || !password || password.length > 128) return res.status(400).json({ error: "Isi username dan sandi." });
  // Cek kedua daftar sekaligus dan selalu hitung hash, supaya username terdaftar tidak bisa ditebak dari waktu atau pesan.
  const [checker, customer] = await Promise.all([staffCredential(username), customerCredential(username)]);
  const role = checker ? "staff" : customer ? "customer" : null;
  const account = checker || customer;
  const valid = await verifyPassword(password, account?.password_hash || await dummyPasswordHash());
  if (!account?.active || !valid) return res.status(401).json({ error: LOGIN_FAILED });
  return signIn(res, role, account);
}

async function register(req, res, body, username) {
  if (await registerLimited(req)) return res.status(429).json({ error: "Terlalu banyak pendaftaran dari jaringan ini. Coba lagi 1 jam." });
  const displayName = String(body.displayName || "").trim().replace(/\s+/g, " ");
  const whatsapp = normalizeWhatsapp(body.whatsapp);
  const email = normalizeEmail(body.email);
  const password = String(body.password || "");
  if (!username || RESERVED_USERNAMES.test(username)) return res.status(400).json({ error: "Username harus 3 sampai 32 karakter (huruf kecil, angka, titik, garis bawah, tanda hubung) dan belum dipakai tim ITPIO." });
  if (!displayName || displayName.length > 100) return res.status(400).json({ error: "Isi nama lengkap (maksimal 100 karakter)." });
  if (!whatsapp) return res.status(400).json({ error: "Isi nomor WhatsApp yang aktif, contoh 0812xxxxxxxx." });
  if (!email) return res.status(400).json({ error: "Isi alamat email yang valid." });
  if (password.length < 12 || password.length > 128) return res.status(400).json({ error: "Sandi harus 12 sampai 128 karakter." });
  try {
    const rows = await supabaseRequest("piobot_customers", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ username, display_name: displayName, whatsapp, email, password_hash: await hashPassword(password) })
    });
    const account = rows?.[0];
    if (!account) throw Object.assign(new Error("Pendaftaran tidak mengembalikan akun."), { status: 502 });
    return signIn(res, "customer", account);
  } catch (error) {
    if (error?.status === 409) return res.status(409).json({ error: "Username atau nomor WhatsApp sudah terdaftar. Masuk dengan akun lama, atau minta Admin mereset sandi." });
    throw error;
  }
}

async function changePassword(req, res, body, current) {
  if (!["staff", "customer"].includes(current?.role)) return res.status(403).json({ error: "Masuk terlebih dahulu." });
  const isCustomer = current.role === "customer";
  const credential = isCustomer ? await customerCredential(current.username) : await staffCredential(current.username);
  if (!credential || (!current.force_change && !await verifyPassword(String(body.oldPassword || ""), credential.password_hash))) {
    return res.status(401).json({ error: "Sandi saat ini tidak cocok." });
  }
  const password = String(body.newPassword || "");
  if (password.length < 12 || password.length > 128) return res.status(400).json({ error: "Kata sandi baru harus 12 sampai 128 karakter." });
  if (await verifyPassword(password, credential.password_hash)) return res.status(400).json({ error: "Pilih sandi yang berbeda." });
  const changes = { password_hash: await hashPassword(password), force_change: false };
  const updated = isCustomer
    ? await updateCustomer(current.username, changes, current.credential_updated_at)
    : await updateChecker(current.username, changes, current.credential_updated_at);
  if (!updated) return res.status(409).json({ error: "Akun berubah. Masuk kembali." });
  return signIn(res, current.role, updated);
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
    if (action === "login") return await login(req, res, body, username);
    if (action === "register") return await register(req, res, body, username);
    const current = await verifyAuth(req);
    if (action === "change-password") return await changePassword(req, res, body, current);
    if (action === "customer-reset") {
      // Owner atau PioChecker (yang sudah membuat sandi pribadi) mereset sandi pelanggan yang lupa.
      if (!(current?.role === "owner" || (current?.role === "staff" && !current.force_change))) return res.status(403).json({ error: "Hanya Owner atau PioChecker yang dapat mereset sandi pelanggan." });
      if (!username) return res.status(400).json({ error: "Username pelanggan tidak valid." });
      const activationCode = generateActivationCode();
      const updated = await updateCustomer(username, { password_hash: await hashPassword(activationCode), force_change: true });
      return updated ? res.status(200).json({ ok: true, activationCode }) : res.status(404).json({ error: "Akun pelanggan tidak ditemukan." });
    }
    if (current?.role !== "owner") return res.status(403).json({ error: "Hanya Owner yang dapat mengelola PioChecker." });
    if (action === "customer-set-active") {
      if (!username || typeof body.active !== "boolean") return res.status(400).json({ error: "Username atau status akun tidak valid." });
      const updated = await updateCustomer(username, { active: body.active });
      return updated ? res.status(200).json({ ok: true }) : res.status(404).json({ error: "Akun pelanggan tidak ditemukan." });
    }
    if (action === "list") {
      const [checkers, history] = await Promise.all([
        supabaseRequest("piobot_checkers?select=username,display_name,active,created_at&order=created_at.asc"),
        supabaseRequest("piobot_checker_history?select=username,active,changed_at&order=id.desc&limit=100")
      ]);
      return res.status(200).json({ checkers, history });
    }
    if (!username) return res.status(400).json({ error: "Username harus 3 sampai 32 karakter. Gunakan huruf, angka, titik, garis bawah, atau tanda hubung." });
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
    if (error?.status === 409) return res.status(409).json({ error: "Username sudah digunakan, termasuk oleh akun nonaktif atau pelanggan. Pilih username baru." });
    console.error("Authentication unavailable", error?.status || error?.name || "unknown");
    return res.status(503).json({ error: "Login sementara tidak dapat diproses. Coba lagi sebentar." });
  }
};

module.exports.normalizeWhatsapp = normalizeWhatsapp;
module.exports.verifyPassword = verifyPassword;
module.exports.dummyPasswordHash = dummyPasswordHash;
module.exports.hashPassword = hashPassword;
