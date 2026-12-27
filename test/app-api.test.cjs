const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

// API aplikasi Android PioBot (api/_lib/app): login Owner (Google ID token) dan PioCheck (sandi, dibatasi),
// token sesi HP 30 hari, daftar + cabut HP dari web, hak keluhan/ACC ditegakkan server, tombol notifikasi
// kedaluwarsa 7 hari, FCM dengan tanda terima dan kirim ulang Urgent/Hard. Database, Google, dan FCM dipalsukan.
process.env.INTEGRATION_SECRET = process.env.INTEGRATION_SECRET || crypto.randomBytes(32).toString("hex");
process.env.GOOGLE_CLIENT_ID = "web-client.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "rahasia-uji";
delete process.env.CLICKUP_API_TOKEN;

// ---- Kunci Google dan Firebase palsu ----
const google = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const googleJwk = { ...google.publicKey.export({ format: "jwk" }), kid: "kunci-1", alg: "RS256", use: "sig" };
const firebase = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.FCM_SERVICE_ACCOUNT_B64 = Buffer.from(JSON.stringify({
  project_id: "piobot-uji", client_email: "fcm@piobot-uji.iam.gserviceaccount.com",
  private_key: firebase.privateKey.export({ format: "pem", type: "pkcs8" })
})).toString("base64");

function idToken(claims = {}, key = google.privateKey, kid = "kunci-1") {
  const now = Math.floor(Date.now() / 1000);
  const enc = v => Buffer.from(JSON.stringify(v)).toString("base64url");
  const body = enc({ alg: "RS256", kid, typ: "JWT" }) + "." + enc({
    iss: "https://accounts.google.com", aud: process.env.GOOGLE_CLIENT_ID, sub: "1234", email: "owner@contoh.id",
    email_verified: true, name: "Owner", iat: now, exp: now + 3600, ...claims
  });
  return body + "." + crypto.sign("RSA-SHA256", Buffer.from(body), key).toString("base64url");
}

const pushes = [];
let fcmStatus = 200;
global.fetch = async (url, options = {}) => {
  const json = (status, data) => ({ ok: status < 300, status, headers: { get: () => "max-age=600" }, json: async () => data, text: async () => JSON.stringify(data) });
  if (String(url) === "https://www.googleapis.com/oauth2/v3/certs") return json(200, { keys: [googleJwk] });
  if (String(url) === "https://oauth2.googleapis.com/token") return json(200, { access_token: "akses-fcm", expires_in: 3600 });
  if (/fcm\.googleapis\.com\/v1\/projects\/piobot-uji\/messages:send$/.test(String(url))) {
    const message = JSON.parse(options.body).message;
    pushes.push(message);
    return fcmStatus === 200 ? json(200, { name: "ok" }) : json(fcmStatus, { error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } });
  }
  throw new Error("fetch tidak terduga: " + url);
};

// ---- Supabase palsu (cukup untuk operator PostgREST yang dipakai) ----
const integrations = require("../api/_lib/integrations");
const TABLES = ["piobot_app_devices", "piobot_app_deliveries", "piobot_app_actions", "piobot_tickets", "piobot_ticket_events",
  "piobot_complaints", "piobot_complaint_messages", "piobot_complaint_actions"];
const db = Object.fromEntries(TABLES.map(t => [t, []]));
const later = { ms: 0 };
const nowIso = () => new Date(Date.now() + later.ms).toISOString();

function test1(value, raw) {
  if (raw === "is.null") return value == null;
  if (raw === "not.is.null") return value != null;
  const [op, ...rest] = raw.split(".");
  const arg = rest.join(".");
  if (op === "eq") return String(value) === arg;
  if (op === "neq") return String(value) !== arg;
  if (op === "in") return arg.slice(1, -1).split(",").includes(String(value));
  if (op === "gt") return String(value) > arg || (typeof value === "number" && value > Number(arg));
  if (op === "gte") return String(value) >= arg;
  if (op === "lt") return typeof value === "number" ? value < Number(arg) : String(value) < arg;
  return true;
}
function matches(row, params) {
  for (const [key, raw] of params) {
    if (["select", "order", "limit", "on_conflict"].includes(key)) continue;
    const [column, inner] = key.split("->>");
    const value = inner ? (row[column] || {})[inner] : row[column];
    if (!test1(value, raw)) return false;
  }
  return true;
}

integrations.supabaseRequest = async (path, options = {}) => {
  const [table, query = ""] = path.split("?");
  const search = new URLSearchParams(query);
  const rows = db[table];
  if (!rows) throw Object.assign(new Error("tabel tidak ada: " + table), { status: 404 });
  const method = options.method || "GET";
  const body = options.body ? JSON.parse(options.body) : null;
  if (method === "GET") {
    let found = rows.filter(row => matches(row, [...search]));
    if (/desc/.test(search.get("order") || "")) found = found.slice().reverse();
    return structuredClone(found.slice(0, Number(search.get("limit") || 1000)));
  }
  if (method === "POST") {
    const conflict = search.get("on_conflict");
    if (conflict) {
      const keys = conflict.split(",");
      if (rows.some(r => keys.every(k => String(r[k]) === String(body[k])))) {
        if (/ignore-duplicates/.test(options.headers?.Prefer || "")) return [];
        throw Object.assign(new Error("duplikat"), { status: 409 });
      }
    }
    const now = nowIso();
    const defaults = {
      piobot_tickets: { status: "new", version: 0, acc: {}, recipients: [], hold: null, result: null },
      piobot_app_devices: { last_seen_at: now, revoked_at: null, foreground_at: null },
      piobot_app_deliveries: { attempts: 0, sent_at: null, received_at: null }
    }[table] || {};
    const row = { id: table === "piobot_app_actions" ? rows.length + 1 : crypto.randomUUID(), created_at: now, updated_at: now, ...defaults, ...body };
    rows.push(row);
    return [structuredClone(row)];
  }
  if (method === "PATCH") {
    const changed = rows.filter(row => matches(row, [...search]));
    changed.forEach(row => Object.assign(row, body, table === "piobot_tickets" ? { updated_at: nowIso() } : {}));
    return structuredClone(changed);
  }
  return null;
};

// ---- Akun dan sesi web palsu ----
const accounts = { owners: new Set(["owner@contoh.id"]), checkers: new Map() };
function passwordHash(password) {
  const salt = crypto.randomBytes(8).toString("base64url");
  return `pbkdf2$100000$${salt}$${crypto.pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("base64url")}`;
}
accounts.checkers.set("cek", { username: "cek", display_name: "Cek", password_hash: passwordHash("sandi-cek-yang-panjang"), active: true, force_change: false, updated_at: "v1" });
accounts.checkers.set("baru", { username: "baru", password_hash: passwordHash("sandi-awal-12345"), active: true, force_change: true, updated_at: "v1" });

let webSession = null;
const authPath = require.resolve("../api/_lib/auth");
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: {
  OWNER_EMAIL: "owner@contoh.id",
  requireRole: async (req, res, roles) => { if (!webSession || !roles.includes(webSession.role)) { res.status(403).json({ error: "Tidak boleh." }); return null; } return webSession; },
  verifyAuth: async () => webSession,
  ownerEnabled: async email => accounts.owners.has(String(email).toLowerCase()),
  staffCredential: async username => structuredClone(accounts.checkers.get(username) || null),
  checkerUsername: value => { const u = String(value || "").trim().toLowerCase(); return /^[a-z0-9][a-z0-9_.-]{2,31}$/.test(u) ? u : ""; }
} };

const workspace = require("../api/workspace");
const fcm = require("../api/_lib/app/fcm");
const reminders = require("../api/cron/reminders");

let ipCounter = 0;
async function call(path, { method, body, token, ip } = {}) {
  const req = { method: method || (body ? "POST" : "GET"), body, url: path, query: {}, headers: { "x-forwarded-for": ip || "10.9.0." + (++ipCounter % 250) } };
  if (token) req.headers.authorization = "Bearer " + token;
  const res = { statusCode: 200, payload: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, getHeader(k) { return this.headers[k]; }, status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; } };
  await workspace(req, res);
  return res;
}

function reset() {
  for (const rows of Object.values(db)) rows.length = 0;
  pushes.length = 0;
  later.ms = 0;
  fcmStatus = 200;
  webSession = null;
  accounts.checkers.get("cek").updated_at = "v1";
  accounts.checkers.get("cek").active = true;
  require("../api/_lib/rate-limit")._memory.clear();
}

const DEVICE = { name: "Samsung A15", appVersion: "1.0.0", fcmToken: "fcm-token-owner-0123456789abcdef" };
async function loginOwner(device = DEVICE) {
  const res = await call("/api/app/login-google", { body: { idToken: idToken(), device } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.payload));
  return res.payload.token;
}
async function loginChecker(device = { ...DEVICE, name: "HP PioCheck", fcmToken: "fcm-token-checker-0123456789abcdef" }) {
  const res = await call("/api/app/login", { body: { username: "cek", password: "sandi-cek-yang-panjang", device } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.payload));
  return res.payload.token;
}

// ================= Login dan sesi =================
test("PioCheck masuk dengan username + sandi; token 30 hari, hanya hash yang disimpan", async () => {
  reset();
  const res = await call("/api/app/login", { body: { username: "cek", password: "sandi-cek-yang-panjang", device: DEVICE } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.role, "piocheck");
  assert.match(res.payload.token, /^pio_[\w-]{40,}$/);
  const days = (Date.parse(res.payload.expiresAt) - Date.now()) / 86400_000;
  assert.ok(days > 29.9 && days <= 30, "berlaku 30 hari");
  const row = db.piobot_app_devices[0];
  assert.notEqual(row.token_hash, res.payload.token);
  assert.equal(row.token_hash, crypto.createHash("sha256").update(res.payload.token).digest("hex"));
  assert.ok(!JSON.stringify(db.piobot_app_devices).includes(res.payload.token), "token asli tidak disimpan di database");
  const me = await call("/api/app/me", { token: res.payload.token });
  assert.equal(me.statusCode, 200);
  assert.equal(me.payload.username, "cek");
});

test("sandi salah ditolak, dan percobaan salah dibatasi per username walau IP berganti", async () => {
  reset();
  const wrong = await call("/api/app/login", { body: { username: "cek", password: "salah-salah-salah" } });
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.payload.error, "Username atau sandi salah.");
  const unknown = await call("/api/app/login", { body: { username: "tidakada", password: "salah-salah-salah" } });
  assert.equal(unknown.payload.error, "Username atau sandi salah.", "username tak terdaftar tidak bisa ditebak");
  let last;
  for (let i = 0; i < 9; i += 1) last = await call("/api/app/login", { body: { username: "cek", password: "masih-salah-" + i } });
  assert.equal(last.statusCode, 429, "dibatasi setelah 8 percobaan");
  const right = await call("/api/app/login", { body: { username: "cek", password: "sandi-cek-yang-panjang" } });
  assert.equal(right.statusCode, 429, "sandi benar pun menunggu 15 menit setelah dibatasi");
  require("../api/_lib/rate-limit")._memory.clear();
});

test("PioCheck yang belum membuat sandi pribadi diminta ke web dulu", async () => {
  reset();
  const res = await call("/api/app/login", { body: { username: "baru", password: "sandi-awal-12345" } });
  assert.equal(res.statusCode, 403);
  assert.match(res.payload.error, /sandi pribadi/);
  assert.equal(db.piobot_app_devices.length, 0);
});

test("Owner masuk dengan Google ID token yang diperiksa server", async () => {
  reset();
  const ok = await call("/api/app/login-google", { body: { idToken: idToken(), device: DEVICE } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.payload.role, "owner");
  assert.equal(db.piobot_app_devices[0].fcm_token, DEVICE.fcmToken);

  const stranger = await call("/api/app/login-google", { body: { idToken: idToken({ email: "orang@lain.id" }) } });
  assert.equal(stranger.statusCode, 403, "akun Google bukan Owner");
  const otherApp = await call("/api/app/login-google", { body: { idToken: idToken({ aud: "aplikasi-lain" }) } });
  assert.equal(otherApp.statusCode, 401);
  const expired = await call("/api/app/login-google", { body: { idToken: idToken({ exp: Math.floor(Date.now() / 1000) - 600 }) } });
  assert.equal(expired.statusCode, 401);
  const unverified = await call("/api/app/login-google", { body: { idToken: idToken({ email_verified: false }) } });
  assert.equal(unverified.statusCode, 401);
  const forged = await call("/api/app/login-google", { body: { idToken: idToken({}, crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey) } });
  assert.equal(forged.statusCode, 401, "tanda tangan palsu");
  const fakeIssuer = await call("/api/app/login-google", { body: { idToken: idToken({ iss: "https://palsu.example" }) } });
  assert.equal(fakeIssuer.statusCode, 401);
  assert.equal(db.piobot_app_devices.length, 1);
  assert.equal((await call("/api/app/config")).payload.googleClientId, process.env.GOOGLE_CLIENT_ID);
});

test("tanpa token, token palsu, atau token kedaluwarsa: aplikasi diminta masuk lagi", async () => {
  reset();
  const none = await call("/api/app/complaints");
  assert.equal(none.statusCode, 401);
  assert.equal(none.payload.code, "signed_out");
  const fake = await call("/api/app/tickets", { token: "pio_" + "x".repeat(43) });
  assert.equal(fake.payload.code, "signed_out");
  const token = await loginChecker();
  db.piobot_app_devices[0].expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await call("/api/app/me", { token })).statusCode, 401);
});

test("cabut HP dari PioAssist web membuat aplikasi di HP itu keluar", async () => {
  reset();
  const ownerToken = await loginOwner();
  const checkerToken = await loginChecker();
  // Owner di web melihat semua HP.
  webSession = { role: "owner", email: "owner@contoh.id" };
  const list = await call("/api/app/devices");
  assert.equal(list.statusCode, 200);
  assert.equal(list.payload.devices.length, 2);
  assert.equal(list.payload.warning, "");
  const checkerDevice = list.payload.devices.find(d => d.role === "piocheck");
  const revoke = await call("/api/app/devices", { body: { id: checkerDevice.id, action: "revoke" } });
  assert.equal(revoke.statusCode, 200);
  const after = await call("/api/app/complaints", { token: checkerToken });
  assert.equal(after.statusCode, 401);
  assert.equal(after.payload.code, "signed_out");
  assert.equal(db.piobot_app_devices.find(d => d.id === checkerDevice.id).fcm_token, null, "HP dicabut tidak menerima notifikasi");
  assert.ok(db.piobot_app_actions.some(a => a.action === "revoke" && a.target === checkerDevice.id && /web/.test(a.actor)), "pencabutan dicatat");
  assert.equal((await call("/api/app/me", { token: ownerToken })).statusCode, 200, "HP lain tetap masuk");
});

test("PioCheck hanya melihat dan mencabut HP miliknya sendiri", async () => {
  reset();
  await loginOwner();
  const checkerToken = await loginChecker();
  const mine = await call("/api/app/devices", { token: checkerToken });
  assert.equal(mine.payload.devices.length, 1);
  assert.equal(mine.payload.devices[0].current, true);
  const ownerDevice = db.piobot_app_devices.find(d => d.role === "owner");
  const attempt = await call("/api/app/devices", { token: checkerToken, body: { id: ownerDevice.id, action: "revoke" } });
  assert.equal(attempt.statusCode, 404);
  assert.equal(ownerDevice.revoked_at, null);
});

test("web memperingatkan bila HP Owner tidak aktif 24 jam", async () => {
  reset();
  webSession = { role: "owner", email: "owner@contoh.id" };
  assert.match((await call("/api/app/devices")).payload.warning, /Belum ada HP Owner/);
  await loginOwner();
  db.piobot_app_devices[0].last_seen_at = new Date(Date.now() - 25 * 3600_000).toISOString();
  const res = await call("/api/app/devices");
  assert.match(res.payload.warning, /HP Owner tidak menerima notifikasi/);
  assert.equal(res.payload.devices[0].stale, true);
});

test("sandi PioCheck diganti atau akun dinonaktifkan: semua HP-nya keluar", async () => {
  reset();
  const token = await loginChecker();
  accounts.checkers.get("cek").updated_at = "v2";
  assert.equal((await call("/api/app/me", { token })).statusCode, 401);
  accounts.checkers.get("cek").updated_at = "v1";
  accounts.checkers.get("cek").active = false;
  assert.equal((await call("/api/app/me", { token })).statusCode, 401);
});

test("satu HP satu sesi: login baru di HP yang sama mencabut sesi lamanya, HP lain tidak tersentuh", async () => {
  reset();
  const samePhone = "a".repeat(64);
  const checkerToken = await loginChecker({ ...DEVICE, name: "Xiaomi 23049PCD8G", installId: samePhone });
  const otherToken = await loginOwner({ ...DEVICE, name: "Xiaomi 23049PCD8G", installId: "b".repeat(64) });
  const ownerToken = await loginOwner({ ...DEVICE, name: "Xiaomi 23049PCD8G", installId: samePhone });
  assert.equal((await call("/api/app/me", { token: checkerToken })).statusCode, 401, "sesi lama di HP yang sama dicabut");
  assert.equal((await call("/api/app/me", { token: otherToken })).statusCode, 200, "HP lain dengan model sama tetap masuk");
  const list = await call("/api/app/devices", { token: ownerToken });
  assert.equal(list.payload.devices.length, 2);
  assert.equal(list.payload.devices.filter(d => d.current).length, 1);
  assert.match(db.piobot_app_devices.find(d => d.role === "piocheck").revoked_by, /HP yang sama/);
});

test("sesi lama tanpa penanda HP dirapikan saat aplikasi baru mengirim penandanya", async () => {
  reset();
  const oldToken = await loginChecker({ ...DEVICE, name: "Xiaomi", installId: "c".repeat(64) });
  const token = await loginOwner({ ...DEVICE, name: "Xiaomi" });
  assert.equal((await call("/api/app/me", { token: oldToken })).statusCode, 200);
  const res = await call("/api/app/fcm", { token, body: { fcmToken: "fcm-token-baru-0123456789abcdef", installId: "c".repeat(64) } });
  assert.equal(res.statusCode, 200);
  assert.equal((await call("/api/app/me", { token: oldToken })).statusCode, 401);
  assert.equal((await call("/api/app/me", { token })).statusCode, 200);
  assert.equal(require("../api/_lib/app/devices").installId("bukan-penanda"), null);
});

test("kolom install_id belum dibuat di database: login dan token FCM tetap jalan", async () => {
  reset();
  const real = integrations.supabaseRequest;
  integrations.supabaseRequest = async (path, options = {}) => {
    if (/install_id/.test(path) || /install_id/.test(options.body || "")) throw Object.assign(new Error("Could not find the 'install_id' column of 'piobot_app_devices' in the schema cache"), { status: 400 });
    return real(path, options);
  };
  try {
    const token = await loginOwner({ ...DEVICE, installId: "d".repeat(64) });
    assert.equal((await call("/api/app/fcm", { token, body: { fcmToken: "fcm-token-baru-0123456789abcdef", installId: "d".repeat(64) } })).statusCode, 200);
    assert.equal((await call("/api/app/me", { token })).statusCode, 200);
  } finally { integrations.supabaseRequest = real; }
});

test("menu Akun: Owner melihat status Google/ClickUp, mendapat link hubungkan Google, dan bisa memutusnya", async t => {
  reset();
  const token = await loginOwner();
  const before = await call("/api/app/integrations", { token });
  assert.equal(before.statusCode, 200, JSON.stringify(before.payload));
  assert.equal(before.payload.google.connected, false);
  assert.equal(before.payload.google.canConnect, true);
  assert.equal(before.payload.clickup.connected, false);

  const link = await call("/api/app/integrations", { token, body: { action: "connect-google" } });
  assert.equal(link.statusCode, 200, JSON.stringify(link.payload));
  const url = new URL(link.payload.url);
  assert.equal(url.pathname, "/api/google/auth");
  assert.equal(url.searchParams.get("connect"), "1");

  // Tiket dari aplikasi menggantikan cookie web: OAuth Google dimulai dengan izin Kalender + Drive.
  const res = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, getHeader(k) { return this.headers[k]; }, status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; }, end() { this.ended = true; } };
  await require("../api/_lib/google/auth")({ method: "GET", url: url.pathname + url.search, query: Object.fromEntries(url.searchParams), headers: { host: url.host } }, res);
  assert.equal(res.statusCode, 302, JSON.stringify(res.payload));
  const google = new URL(res.headers.Location);
  assert.equal(google.host, "accounts.google.com");
  assert.match(google.searchParams.get("scope"), /calendar\.events/);
  assert.match(google.searchParams.get("state"), /^connect-/);

  // Tiket palsu atau kedaluwarsa ditolak.
  const ticket = require("../api/_lib/google/app-ticket");
  assert.equal(ticket.verify(url.searchParams.get("ticket") + "x"), null);
  assert.equal(ticket.verify(url.searchParams.get("ticket"), Date.now() + ticket.TTL_MS + 1000), null);
  assert.equal(ticket.verify(url.searchParams.get("ticket")).email, "owner@contoh.id");

  // Izin Google tersimpan di server (dipalsukan; aslinya terenkripsi di piobot_integrations).
  let stored = null;
  const real = { get: integrations.getStoredGoogleSession, del: integrations.deleteStoredGoogleSession };
  integrations.getStoredGoogleSession = async () => stored;
  integrations.deleteStoredGoogleSession = async () => { stored = null; };
  t.after(() => { integrations.getStoredGoogleSession = real.get; integrations.deleteStoredGoogleSession = real.del; });
  stored = { access_token: "a", refresh_token: "r", expires_at: Date.now() + 3600_000, email: "owner@contoh.id" };
  const after = await call("/api/app/integrations", { token });
  assert.equal(after.payload.google.connected, true);
  assert.equal(after.payload.google.email, "owner@contoh.id");
  const off = await call("/api/app/integrations", { token, body: { action: "disconnect-google" } });
  assert.equal(off.statusCode, 200);
  assert.equal((await call("/api/app/integrations", { token })).payload.google.connected, false);
});

test("menu Akun: PioCheck tidak bisa melihat atau mengubah akun terhubung", async () => {
  reset();
  const token = await loginChecker();
  assert.equal((await call("/api/app/integrations", { token })).statusCode, 403);
  assert.equal((await call("/api/app/integrations", { token, body: { action: "connect-google" } })).statusCode, 403);
});

test("keluar dari aplikasi mencabut token HP itu", async () => {
  reset();
  const token = await loginChecker();
  assert.equal((await call("/api/app/logout", { token, body: {} })).statusCode, 200);
  assert.equal((await call("/api/app/me", { token })).statusCode, 401);
});

// ================= Keluhan: hak ditegakkan server =================
function complaint(priority, extra = {}) {
  const row = { id: crypto.randomUUID(), code: "K-" + priority.toUpperCase(), name: "Budi", whatsapp: "6281234567890", service: "Laptop", status: "menunggu_admin", priority, created_at: nowIso(), updated_at: nowIso(), ...extra };
  db.piobot_complaints.push(row);
  return row;
}

test("kotak masuk keluhan: PioCheck tidak menerima dan tidak bisa menangani Urgent", async () => {
  reset();
  const urgent = complaint("urgent");
  const hard = complaint("hard");
  const checker = await loginChecker();
  const owner = await loginOwner();
  const seenByChecker = await call("/api/app/complaints?status=perlu", { token: checker });
  assert.deepEqual(seenByChecker.payload.complaints.map(c => c.priority), ["hard"]);
  const seenByOwner = await call("/api/app/complaints?status=perlu", { token: owner });
  assert.deepEqual(seenByOwner.payload.complaints.map(c => c.priority), ["urgent", "hard"]);

  const blocked = await call("/api/app/complaints", { token: checker, body: { id: urgent.id, action: "balas", message: "Halo" } });
  assert.equal(blocked.statusCode, 403, "ditolak server, bukan hanya disembunyikan");
  assert.equal(db.piobot_complaint_messages.length, 0);
  const blockedPriority = await call("/api/app/complaints", { token: checker, body: { id: urgent.id, action: "prioritas", priority: "low" } });
  assert.equal(blockedPriority.statusCode, 403);

  const reply = await call("/api/app/complaints", { token: checker, body: { id: hard.id, action: "balas", message: "Kami cek laptopnya, ya." } });
  assert.equal(reply.statusCode, 200);
  assert.equal(db.piobot_complaint_messages.at(-1).content, "Kami cek laptopnya, ya.");
  assert.match(db.piobot_complaint_actions.at(-1).actor, /PioCheck cek · HP HP PioCheck/);
  const logged = db.piobot_app_actions.filter(a => a.route === "complaints");
  assert.deepEqual(logged.map(a => [a.action, a.status]), [["balas", 403], ["prioritas", 403], ["balas", 200]], "tiap tindakan dicatat, termasuk yang ditolak");
  assert.ok(logged.every(a => a.device_id), "dicatat dari HP mana");

  const done = await call("/api/app/complaints", { token: owner, body: { id: urgent.id, action: "selesai" } });
  assert.equal(done.statusCode, 200);
  assert.equal(urgent.status, "selesai");
});

// ================= Tiket ACC: aturan yang sama dengan /api/tickets =================
function draft(kind, extra = {}) {
  const row = { id: crypto.randomUUID(), agent: "piostudio", kind, title: "Draf " + kind, request: { brief: "brief" }, status: "awaiting_acc",
    result: { content: "Isi draf versi 2" }, version: 2, acc: {}, recipients: [], hold: null, created_at: nowIso(), updated_at: nowIso(), ...extra };
  db.piobot_tickets.push(row);
  return row;
}

test("rencana posting hanya bisa di-ACC Owner, juga dari aplikasi", async () => {
  reset();
  const plan = draft("pspost");
  const checker = await loginChecker();
  const owner = await loginOwner();
  const denied = await call("/api/app/tickets", { token: checker, body: { action: "approve", id: plan.id, version: 2 } });
  assert.equal(denied.statusCode, 403);
  assert.equal(plan.status, "awaiting_acc");
  const ok = await call("/api/app/tickets", { token: owner, body: { action: "approve", id: plan.id, version: 2 } });
  assert.equal(ok.statusCode, 200);
  assert.equal(plan.status, "approved");
  assert.equal(db.piobot_ticket_events.at(-1).actor, "owner");
});

test("ACC selalu menyebut versi draf; versi lama ditolak", async () => {
  reset();
  const brief = draft("psdraft");
  const checker = await loginChecker();
  const noVersion = await call("/api/app/tickets", { token: checker, body: { action: "approve", id: brief.id } });
  assert.equal(noVersion.statusCode, 400);
  const stale = await call("/api/app/tickets", { token: checker, body: { action: "approve", id: brief.id, version: 1 } });
  assert.equal(stale.statusCode, 409);
  const ok = await call("/api/app/tickets", { token: checker, body: { action: "approve", id: brief.id, version: 2, forward: false } });
  assert.equal(ok.statusCode, 200);
  assert.equal(db.piobot_ticket_events.at(-1).data.version, 2);
});

test("revisi PioCheck ditahan untuk Owner", async () => {
  reset();
  const brief = draft("psdraft");
  const checker = await loginChecker();
  const res = await call("/api/app/tickets", { token: checker, body: { action: "revise", id: brief.id, version: 2, note: "Ganti judul" } });
  assert.equal(res.statusCode, 200);
  assert.equal(brief.status, "ditahan_owner");
  assert.equal(brief.hold.type, "usulan");
  const decide = await call("/api/app/tickets", { token: checker, body: { action: "decide", id: brief.id, pick: "0" } });
  assert.equal(decide.statusCode, 403, "hanya Owner yang memutuskan");
});

test("materi PioLearn perlu dua ACC dan daftar penerima", async () => {
  reset();
  const material = draft("plmateri", { agent: "piolearn" });
  const checker = await loginChecker();
  const owner = await loginOwner();
  const noRecipients = await call("/api/app/tickets", { token: owner, body: { action: "approve", id: material.id, version: 2 } });
  assert.equal(noRecipients.statusCode, 400);
  await call("/api/app/tickets", { token: owner, body: { action: "recipients", id: material.id, recipients: "a@contoh.id, b@contoh.id" } });
  const first = await call("/api/app/tickets", { token: owner, body: { action: "approve", id: material.id, version: 2 } });
  assert.equal(first.statusCode, 200);
  assert.equal(material.status, "awaiting_acc", "belum lengkap tanpa PioCheck");
  const second = await call("/api/app/tickets", { token: checker, body: { action: "approve", id: material.id, version: 2 } });
  assert.equal(second.statusCode, 200);
  assert.equal(material.status, "approved");
});

test("tombol aksi notifikasi kedaluwarsa 7 hari dan hanya berlaku di HP penerimanya", async () => {
  reset();
  const brief = draft("psdraft");
  const checker = await loginChecker();
  const owner = await loginOwner();
  const checkerDevice = db.piobot_app_devices.find(d => d.role === "piocheck");
  const old = { id: crypto.randomUUID(), device_id: checkerDevice.id, dedupe_key: "x", priority: "task", payload: {}, created_at: new Date(Date.now() - 8 * 86400_000).toISOString() };
  const fresh = { id: crypto.randomUUID(), device_id: checkerDevice.id, dedupe_key: "y", priority: "task", payload: {}, created_at: nowIso() };
  db.piobot_app_deliveries.push(old, fresh);
  const expired = await call("/api/app/tickets", { token: checker, body: { action: "approve", id: brief.id, version: 2, notificationId: old.id } });
  assert.equal(expired.statusCode, 410);
  const otherPhone = await call("/api/app/tickets", { token: owner, body: { action: "approve", id: brief.id, version: 2, notificationId: fresh.id } });
  assert.equal(otherPhone.statusCode, 403);
  assert.equal(brief.status, "awaiting_acc");
  const ok = await call("/api/app/tickets", { token: checker, body: { action: "approve", id: brief.id, version: 2, forward: false, notificationId: fresh.id } });
  assert.equal(ok.statusCode, 200);
});

test("laporan harian bisa dibuka dari aplikasi; PioCheck tidak melihat hitungan Urgent", async () => {
  reset();
  // Laporan hanya memuat periode yang sudah ditutup (21.00 WIB): keluhan dibuat 1 jam sebelum penutupan terakhir,
  // supaya tes tidak bergantung pada jam berapa ia dijalankan.
  const WIB = 7 * 3600_000;
  const local = new Date(Date.now() + WIB);
  let close = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 21) - WIB;
  if (close > Date.now()) close -= 86400_000;
  const at = new Date(close - 3600_000).toISOString();
  complaint("urgent", { created_at: at });
  complaint("hard", { created_at: at });
  const checker = await loginChecker();
  const owner = await loginOwner();
  const mine = await call("/api/app/report", { token: checker });
  assert.equal(mine.statusCode, 200);
  assert.ok(Array.isArray(mine.payload.reports) && mine.payload.reports.length === 7);
  const total = r => r.payload.reports.reduce((n, day) => n + day.complaints.total, 0);
  assert.equal(total(mine), 1);
  assert.equal(total(await call("/api/app/report", { token: owner })), 2);
});

// ================= FCM: kirim, tanda terima, kirim ulang =================
test("FCM: Urgent hanya ke HP Owner, isi data saja; kabar yang sama tidak dikirim dua kali", async () => {
  reset();
  await loginOwner();
  await loginChecker();
  const devices = await fcm.activeDevices();
  assert.equal(devices.length, 2);
  const message = { key: "complaint:1:urgent", kind: "complaint", priority: "urgent", title: "PioBot · URGENT K-1", body: "Budi", ref: "1" };
  assert.equal(await fcm.deliver(message, { devices }), 1);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].token, DEVICE.fcmToken);
  assert.equal(pushes[0].android.priority, "HIGH");
  assert.equal(pushes[0].notification, undefined, "data saja: aplikasi yang memilih saluran dan menyembunyikan isi di layar kunci");
  assert.equal(pushes[0].data.priority, "urgent");
  assert.ok(Object.values(pushes[0].data).every(v => typeof v === "string"));
  assert.equal(await fcm.deliver(message, { devices }), 0, "dedupe per HP");
  assert.equal(pushes.length, 1);

  assert.equal(await fcm.deliver({ ...message, key: "complaint:2:hard", priority: "hard" }, { devices }), 2, "Hard ke Owner + PioCheck");
  assert.equal(await fcm.deliver({ ...message, key: "complaint:3:medium", priority: "medium" }, { devices }), 1, "Medium ke PioCheck");
  assert.equal(pushes.at(-1).token, "fcm-token-checker-0123456789abcdef");
});

test("FCM: Urgent/Hard yang belum diterima 10 menit dikirim ulang; yang sudah diterima tidak", async () => {
  reset();
  const ownerToken = await loginOwner();
  await loginChecker();
  const devices = await fcm.activeDevices();
  await fcm.deliver({ key: "a", kind: "complaint", priority: "urgent", title: "A", body: "a", ref: "a" }, { devices });
  await fcm.deliver({ key: "b", kind: "complaint", priority: "hard", title: "B", body: "b", ref: "b" }, { devices });
  await fcm.deliver({ key: "c", kind: "complaint", priority: "medium", title: "C", body: "c", ref: "c" }, { devices });
  assert.equal(pushes.length, 4);
  // HP Owner mengirim tanda terima untuk kabar Hard.
  const ownerDevice = db.piobot_app_devices.find(d => d.role === "owner");
  const hardForOwner = db.piobot_app_deliveries.find(d => d.device_id === ownerDevice.id && d.dedupe_key === "b");
  const receipt = await call("/api/app/receipt", { token: ownerToken, body: { id: hardForOwner.id } });
  assert.equal(receipt.statusCode, 200);
  assert.ok(hardForOwner.received_at);

  pushes.length = 0;
  assert.equal(await fcm.resendPending({ devices, now: new Date(Date.now() + 5 * 60_000) }), 0, "belum 10 menit");
  const resent = await fcm.resendPending({ devices, now: new Date(Date.now() + 11 * 60_000) });
  assert.equal(resent, 2, "Urgent ke Owner + Hard ke PioCheck; Medium dan yang sudah diterima tidak");
  assert.deepEqual(pushes.map(p => p.data.priority).sort(), ["hard", "urgent"]);
  assert.ok(pushes.every(p => p.data.resend === "1"));
  assert.ok(db.piobot_app_deliveries.filter(d => d.attempts === 2).length === 2);
});

test("tanda terima hanya untuk HP sendiri", async () => {
  reset();
  await loginOwner();
  const checkerToken = await loginChecker();
  const devices = await fcm.activeDevices();
  await fcm.deliver({ key: "u", kind: "complaint", priority: "urgent", title: "U", body: "u", ref: "u" }, { devices });
  const forOwner = db.piobot_app_deliveries[0];
  await call("/api/app/receipt", { token: checkerToken, body: { id: forOwner.id } });
  assert.equal(forOwner.received_at, null);
});

test("token FCM yang sudah tidak berlaku dihapus dari HP", async () => {
  reset();
  await loginOwner();
  fcmStatus = 404;
  await fcm.deliver({ key: "z", kind: "complaint", priority: "urgent", title: "Z", body: "z", ref: "z" }, { devices: await fcm.activeDevices() });
  assert.equal(db.piobot_app_devices[0].fcm_token, null);
});

test("cron: keluhan dan tiket ACC dikirim ke aplikasi menurut hak, tanpa langganan browser", async () => {
  reset();
  await loginOwner();
  await loginChecker();
  const devices = await fcm.activeDevices();
  complaint("urgent");
  complaint("medium");
  await reminders.notifyComplaints([], new Date("2026-12-04T05:00:00.000Z"), devices);
  const byPriority = Object.fromEntries(pushes.map(p => [p.data.priority, p.token]));
  assert.equal(byPriority.urgent, DEVICE.fcmToken);
  assert.equal(byPriority.medium, "fcm-token-checker-0123456789abcdef");
  assert.equal(pushes.length, 2);
  assert.ok(db.piobot_complaints.every(c => c.notified_at), "ditandai sudah dikabarkan");

  pushes.length = 0;
  const plan = draft("pspost", { result: { content: "# Rencana Desember\n\n| Tanggal | Isi |" } });
  draft("psdraft", { status: "ditahan_owner", hold: { type: "usulan", items: [] } });
  await reminders.notifyTickets([], new Date(), devices);
  const task = pushes.filter(p => p.data.priority === "task");
  assert.equal(task.length, 2, "draf siap ACC ke Owner + PioCheck");
  assert.equal(task[0].data.ref, plan.id);
  assert.equal(task[0].data.version, "2");
  assert.match(task[0].data.summary, /Rencana Desember/, "ringkasan draf ikut, supaya tidak menyetujui tanpa membaca");
  const held = pushes.filter(p => p.data.priority === "owner");
  assert.equal(held.length, 1);
  assert.equal(held[0].token, DEVICE.fcmToken, "putusan tiket ditahan hanya ke Owner");
});

test("rute /api/app lewat vercel.json dan workspace", () => {
  const config = require("../vercel.json");
  assert.ok(config.rewrites.some(r => r.source.includes("|app)/:action")));
});

// ================= Chat =================
test("chat di aplikasi memakai otak chat web dengan sesi HP, dan butuh token HP", async () => {
  reset();
  const chat = require("../api/chat");
  const original = chat.handleAs;
  const seen = [];
  chat.handleAs = async (session, body, res) => { seen.push({ session, body }); return res.status(200).json({ reply: "Halo Owner", sources: [], actions: [] }); };
  try {
    const anon = await call("/api/app/chat", { body: { messages: [{ role: "user", content: "halo" }] } });
    assert.equal(anon.statusCode, 401);
    assert.equal(seen.length, 0, "tanpa token HP tidak sampai ke model");

    const token = await loginOwner();
    const res = await call("/api/app/chat", { body: { messages: [{ role: "user", content: "jadwal besok apa?" }], effort: "high" }, token });
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.reply, "Halo Owner");
    assert.equal(seen[0].session.role, "owner");
    assert.equal(seen[0].session.email, "owner@contoh.id");
    assert.ok(db.piobot_app_actions.some(a => a.route === "chat" && a.status === 200), "tiap pesan tercatat");

    const get = await call("/api/app/chat", { method: "GET", token });
    assert.equal(get.statusCode, 405);
  } finally {
    chat.handleAs = original;
  }
});

test("handleAs memakai sesi yang diberikan, bukan cookie, dan memeriksa format percakapan yang sama", async () => {
  const chat = require("../api/chat");
  const res = { statusCode: 200, payload: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; } };
  await chat.handleAs({ role: "owner", email: "owner@contoh.id" }, { messages: [] }, res);
  assert.equal(res.statusCode, 400, "percakapan kosong ditolak seperti di web");
  assert.doesNotMatch(JSON.stringify(res.payload), /Harap .Login/, "sesi HP dianggap sudah masuk");
});

// ================= Login email Owner (cadangan Google) =================
test("Owner membuat sandi aplikasi di web, lalu bisa masuk di HP dengan email + sandi itu", async () => {
  reset();
  db.piobot_owners = [{ email: "owner@contoh.id", active: true, app_password_hash: null, app_password_updated_at: null }];
  try {
    const before = await call("/api/app/login-email", { body: { email: "owner@contoh.id", password: "apa-saja-123456", device: DEVICE } });
    assert.equal(before.statusCode, 401, "belum ada sandi aplikasi = tidak bisa masuk");

    webSession = { role: "staff", username: "cek" };
    assert.equal((await call("/api/app/owner-password", { body: { password: "sandi-aplikasi-owner" } })).statusCode, 403, "PioCheck tidak boleh");
    webSession = { role: "owner", email: "owner@contoh.id" };
    assert.equal((await call("/api/app/owner-password", { body: { password: "pendek" } })).statusCode, 400);
    const set = await call("/api/app/owner-password", { body: { password: "sandi-aplikasi-owner" } });
    assert.equal(set.statusCode, 200, JSON.stringify(set.payload));
    assert.match(db.piobot_owners[0].app_password_hash, /^pbkdf2\$/, "hanya hash yang disimpan");
    assert.equal((await call("/api/app/owner-password", {})).payload.set, true);
    webSession = null;

    const wrong = await call("/api/app/login-email", { body: { email: "owner@contoh.id", password: "sandi-salah-sekali", device: DEVICE } });
    assert.equal(wrong.statusCode, 401);
    const other = await call("/api/app/login-email", { body: { email: "orang@lain.id", password: "sandi-aplikasi-owner", device: DEVICE } });
    assert.equal(other.statusCode, 401, "email bukan Owner ditolak dengan pesan yang sama");
    assert.equal(other.payload.error, wrong.payload.error);

    const ok = await call("/api/app/login-email", { body: { email: " Owner@Contoh.id ", password: "sandi-aplikasi-owner", device: DEVICE } });
    assert.equal(ok.statusCode, 200, JSON.stringify(ok.payload));
    assert.equal(ok.payload.role, "owner");
    const me = await call("/api/app/me", { token: ok.payload.token });
    assert.equal(me.payload.role, "owner");
    assert.equal(me.payload.email, "owner@contoh.id");
    assert.ok(db.piobot_app_actions.some(a => a.route === "login-email" && a.status === 200));
  } finally {
    delete db.piobot_owners;
  }
});

test("login email dibatasi percobaan salah per email walau IP berganti", async () => {
  reset();
  db.piobot_owners = [{ email: "owner@contoh.id", active: true, app_password_hash: passwordHash("sandi-aplikasi-owner") }];
  try {
    let last;
    for (let i = 0; i < 9; i++) last = await call("/api/app/login-email", { body: { email: "owner@contoh.id", password: "salah-" + i + "-xxxxxxxx", device: DEVICE } });
    assert.equal(last.statusCode, 429);
  } finally {
    delete db.piobot_owners;
  }
});

test("tab Kelas: butuh token HP, hak mengikuti sesi, dan tombol notifikasi lama ditolak", async t => {
  reset();
  const pengajar = require("../api/_lib/learn/pengajar");
  const asli = { daftar: pengajar.daftar, aksi: pengajar.aksi };
  t.after(() => Object.assign(pengajar, asli));
  const panggilan = [];
  pengajar.daftar = async (session, q) => { panggilan.push([session.role, q.status, q.id]); return { items: [], usulan: 0 }; };
  pengajar.aksi = async (session, body) => { panggilan.push([session.role, body.action]); return { message: "ok" }; };
  assert.equal((await call("/api/app/kelas")).statusCode, 401);
  assert.equal(panggilan.length, 0);
  const checker = await loginChecker(), owner = await loginOwner();
  assert.equal((await call("/api/app/kelas?status=selesai", { token: checker })).statusCode, 200);
  const id = crypto.randomUUID();
  assert.equal((await call("/api/app/kelas", { token: owner, body: { action: "jawab", id, jawaban: "rahasia isi" } })).statusCode, 200);
  assert.deepEqual(panggilan, [["staff", "selesai", ""], ["owner", "jawab"]]);
  const catatan = db.piobot_app_actions.at(-1);
  assert.deepEqual([catatan.route, catatan.action, catatan.target], ["kelas", "jawab", id]);
  assert.ok(!JSON.stringify(catatan).includes("rahasia isi"));
  const lama = { id: crypto.randomUUID(), device_id: db.piobot_app_devices.find(d => d.role === "owner").id, dedupe_key: "k", priority: "task", payload: {}, created_at: new Date(Date.now() - 8 * 86400_000).toISOString() };
  db.piobot_app_deliveries.push(lama);
  assert.equal((await call("/api/app/kelas", { token: owner, body: { action: "jawab", id, jawaban: "x", notificationId: lama.id } })).statusCode, 410);
  assert.equal(panggilan.length, 2);
});
