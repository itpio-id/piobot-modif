// Tiket singkat agar aplikasi HP bisa membuka "Hubungkan Google" di browser tanpa cookie login web.
// Ditandatangani HMAC dengan INTEGRATION_SECRET, berlaku 10 menit, hanya untuk memulai OAuth Kalender/Drive.
// Hasil akhirnya tetap ditentukan Google: callback hanya menyimpan izin bila yang login akun Google utama workspace.
const crypto = require("crypto");

const TTL_MS = 10 * 60_000;
const PURPOSE = "google-connect";

const sign = (secret, body) => crypto.createHmac("sha256", secret).update("app-ticket:" + body).digest("base64url");

function issue(email, now = Date.now(), secret = process.env.INTEGRATION_SECRET) {
  if (!secret) throw Object.assign(new Error("INTEGRATION_SECRET belum diisi di server."), { expose: true, status: 503 });
  const body = Buffer.from(JSON.stringify({ p: PURPOSE, e: String(email).toLowerCase(), x: now + TTL_MS })).toString("base64url");
  return body + "." + sign(secret, body);
}

function verify(ticket, now = Date.now(), secret = process.env.INTEGRATION_SECRET) {
  const [body, mac] = String(ticket || "").split(".");
  if (!secret || !body || !mac) return null;
  const expected = Buffer.from(sign(secret, body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  let data;
  try { data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
  if (!data || data.p !== PURPOSE || !(Number(data.x) > now) || !data.e) return null;
  return { email: String(data.e) };
}

module.exports = { issue, verify, TTL_MS };
