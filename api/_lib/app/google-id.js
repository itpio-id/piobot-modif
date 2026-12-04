// Memeriksa Google ID token dari aplikasi Android (Credential Manager / Google Sign-In).
// Tanda tangan dicek dengan kunci publik Google (JWKS), lalu penerbit, audiens, masa berlaku, dan email terverifikasi.
const crypto = require("crypto");

const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
let cache = { keys: null, until: 0 };

function fail(message) {
  return Object.assign(new Error(message), { expose: true, status: 401 });
}

// Client ID yang boleh menjadi audiens token: client Web yang sama dengan login web (serverClientId di aplikasi),
// ditambah daftar opsional APP_GOOGLE_CLIENT_IDS (dipisah koma).
function audiences() {
  return [process.env.GOOGLE_CLIENT_ID, ...String(process.env.APP_GOOGLE_CLIENT_IDS || "").split(",")]
    .map(v => String(v || "").trim()).filter(Boolean);
}

async function googleKeys(fetchImpl = fetch) {
  if (cache.keys && cache.until > Date.now()) return cache.keys;
  const response = await fetchImpl(CERTS_URL, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw Object.assign(new Error("Kunci Google tidak dapat dibaca."), { status: 503 });
  const data = await response.json();
  const age = Number((/max-age=(\d+)/.exec(response.headers?.get?.("cache-control") || "") || [])[1] || 3600);
  cache = { keys: data.keys || [], until: Date.now() + Math.min(age, 86400) * 1000 };
  return cache.keys;
}

function decodePart(part) {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

async function verifyGoogleIdToken(token, options = {}) {
  const text = String(token || "");
  const parts = text.split(".");
  if (parts.length !== 3 || text.length > 4096) throw fail("Token Google tidak valid.");
  let header, payload;
  try { header = decodePart(parts[0]); payload = decodePart(parts[1]); } catch { throw fail("Token Google tidak valid."); }
  if (header.alg !== "RS256" || !header.kid) throw fail("Token Google tidak valid.");
  const keys = options.keys || await googleKeys(options.fetch);
  const jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) throw fail("Token Google tidak dikenal. Coba masuk lagi.");
  const valid = crypto.verify("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1]), crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(parts[2], "base64url"));
  if (!valid) throw fail("Tanda tangan token Google tidak cocok.");
  const now = Math.floor((options.now || Date.now()) / 1000);
  const allowed = options.audiences || audiences();
  if (!allowed.length) throw Object.assign(new Error("GOOGLE_CLIENT_ID server belum diisi."), { expose: true, status: 503 });
  if (!ISSUERS.has(payload.iss)) throw fail("Token bukan dari Google.");
  if (!allowed.includes(payload.aud)) throw fail("Token Google untuk aplikasi lain.");
  if (!(Number(payload.exp) > now - 60) || Number(payload.iat) > now + 300) throw fail("Token Google sudah kedaluwarsa. Coba masuk lagi.");
  if (payload.email_verified !== true && payload.email_verified !== "true") throw fail("Email Google belum terverifikasi.");
  return { email: String(payload.email || "").trim().toLowerCase(), name: String(payload.name || ""), sub: String(payload.sub || "") };
}

module.exports = { verifyGoogleIdToken, audiences, _reset: () => { cache = { keys: null, until: 0 }; } };
