// API aplikasi Android PioBot: /api/app/<aksi> (spec-v2-prioritas-apk.md bagian 6).
//   GET  config            Client ID Google untuk tombol masuk (publik, bukan rahasia)
//   GET  release           APK terbaru untuk halaman unduhan /app (publik; dari GitHub Releases)
//   POST login-google      { idToken, device }          Owner: Google ID token → token sesi HP 30 hari
//   POST login             { username, password, device } PioCheck: username + sandi (dibatasi percobaan salah)
//   POST login-email       { email, password, device }  Owner, cadangan bila Google gagal: email Owner + sandi aplikasi
//   GET/POST owner-password { password }                Owner (web atau HP): status / buat / ganti sandi aplikasi
//   POST logout                                         HP ini keluar (token dicabut)
//   GET  me                                             siapa yang login di HP ini
//   POST fcm               { fcmToken, installId }      simpan/ganti token FCM HP ini (+ rapikan sesi lama HP ini)
//   POST heartbeat         { foreground }               tanda aktif (aplikasi terbuka = tiap 1 menit)
//   POST receipt           { id }                       tanda "notif diterima"
//   GET/POST devices       { id, action: "revoke" }     daftar HP + cabut HP (juga dari PioAssist web)
//   GET/POST complaints    sama dengan /api/help/complaints (api/_lib/help/admin.js)
//   GET/POST tickets       sama dengan /api/tickets (ACC Gate, aturan api/_lib/acc/rules.js)
//   GET/POST kelas         tab Kelas: pertanyaan member itpio.id yang menunggu pengajar (api/_lib/learn/pengajar.js)
//   GET  report            laporan harian (api/_lib/acc/report.js)
//   POST chat              { messages, effort }         chat teks dengan PioBot, otak yang sama dengan chat PioAssist web
//   GET/POST integrations  { action: connect-google | disconnect-google }  Owner: status Google + ClickUp, hubungkan/putus Google
// Hak ditegakkan di server: sesi HP diubah ke bentuk sesi web, lalu ditangani kode yang sama dengan web.
// Token gateway Hermes dan kunci server tidak pernah dikirim ke HP.
const auth = require("../auth");
const staff = require("../auth/staff");
const rateLimit = require("../rate-limit");
const integrations = require("../integrations");
const devices = require("./devices");
const { verifyGoogleIdToken, audiences } = require("./google-id");
const release = require("./release");
const appTicket = require("../google/app-ticket");
const { clickupStatus } = require("../clickup/status");
const { publicUrl } = require("../public-url");
const { handleComplaints } = require("../help/admin");
const tickets = require("../../tickets");
const chat = require("../../chat");
const pengajar = require("../learn/pengajar");

const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_LIMIT = 8;
const ACTION_TTL_MS = 7 * 86400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(status, message, code) {
  return Object.assign(new Error(message), { expose: true, status, code });
}

async function audit(entry) {
  await integrations.supabaseRequest("piobot_app_actions", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(entry) })
    .catch(error => console.error("App action log failed", error && error.status || "unknown"));
}

function whoOf(session) {
  return session.role === "owner" ? "Owner " + (session.email || "") : "PioCheck " + (session.username || "");
}

// Tombol aksi di notifikasi kedaluwarsa 7 hari, dan hanya berlaku di HP yang menerimanya.
async function checkNotificationAction(body, device) {
  const id = String(body.notificationId || "");
  if (!id) return;
  if (!UUID.test(id)) throw fail(400, "Notifikasi tidak valid.");
  const rows = await integrations.supabaseRequest("piobot_app_deliveries?select=id,device_id,created_at&limit=1&id=eq." + id);
  const row = rows && rows[0];
  if (!row || row.device_id !== device.id) throw fail(403, "Tombol ini bukan untuk HP ini. Buka tiketnya di aplikasi.");
  if (Date.now() - Date.parse(row.created_at) > ACTION_TTL_MS) throw fail(410, "Tombol di notifikasi ini sudah kedaluwarsa (7 hari). Buka tiketnya di aplikasi.");
}

async function loginGoogle(req, res, body) {
  if (await rateLimit.isLimited("app-login:" + rateLimit.clientIp(req), { limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS })) throw fail(429, "Terlalu banyak percobaan masuk. Coba lagi 15 menit.");
  const google = await verifyGoogleIdToken(body.idToken);
  if (!google.email || !await auth.ownerEnabled(google.email)) throw fail(403, "Akun Google ini bukan Owner PioBot.");
  const created = await devices.createDevice({ role: "owner", email: google.email }, body.device || {});
  await audit({ device_id: created.deviceId, actor: "Owner " + google.email, route: "login-google", action: "login", status: 200 });
  return res.status(200).json({ token: created.token, expiresAt: created.expiresAt, deviceId: created.deviceId, role: "owner", name: google.name || "Owner", email: google.email });
}

// ---- Login email Owner (cadangan login Google) ----
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const OWNER_PASSWORD_SQL = "Jalankan supabase/piobot_owner_app_password.sql di Supabase SQL Editor dulu.";

function ownerPasswordTableError(error) {
  return /app_password/i.test(String(error && error.message || "")) || (error && error.status === 400)
    ? fail(503, OWNER_PASSWORD_SQL) : error;
}

async function ownerRow(email) {
  const params = new URLSearchParams({ email: "eq." + email, active: "eq.true", select: "email,app_password_hash,app_password_updated_at", limit: "1" });
  try { return (await integrations.supabaseRequest("piobot_owners?" + params))?.[0] || null; }
  catch (error) { throw ownerPasswordTableError(error); }
}

async function loginEmail(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase();
  const ipLimited = await rateLimit.isLimited("app-login:" + rateLimit.clientIp(req), { limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS });
  const emailLimited = EMAIL.test(email) && await rateLimit.isLimited("app-login-email:" + email, { limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS });
  if (ipLimited || emailLimited) throw fail(429, "Terlalu banyak percobaan masuk. Coba lagi 15 menit.");
  const password = String(body.password || "");
  if (!EMAIL.test(email) || !password || password.length > 128) throw fail(400, "Isi email Owner dan sandi aplikasi.");
  const row = await ownerRow(email);
  // Selalu hitung hash supaya email Owner tidak bisa ditebak dari waktu respons.
  const valid = await staff.verifyPassword(password, row && row.app_password_hash || await staff.dummyPasswordHash());
  if (!row || !row.app_password_hash || !valid) throw fail(401, "Email atau sandi aplikasi salah. Sandi aplikasi dibuat Owner di PioAssist web.");
  const created = await devices.createDevice({ role: "owner", email }, body.device || {});
  await audit({ device_id: created.deviceId, actor: "Owner " + email, route: "login-email", action: "login", status: 200 });
  return res.status(200).json({ token: created.token, expiresAt: created.expiresAt, deviceId: created.deviceId, role: "owner", name: "Owner", email });
}

async function ownerPasswordRoute(req, res, body) {
  const session = await eitherSession(req);
  if (!session || session.role !== "owner") throw fail(403, "Hanya Owner yang bisa mengatur sandi aplikasi.");
  const email = String(session.email || "").trim().toLowerCase();
  if (req.method === "GET") {
    const row = await ownerRow(email);
    return res.status(200).json({ set: Boolean(row && row.app_password_hash), updatedAt: row && row.app_password_updated_at || null, email });
  }
  const password = String(body.password || "");
  if (password.length < 12 || password.length > 128) throw fail(400, "Sandi aplikasi minimal 12 karakter.");
  const now = new Date().toISOString();
  try {
    await integrations.supabaseRequest("piobot_owners?" + new URLSearchParams({ email: "eq." + email }), {
      method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ app_password_hash: await staff.hashPassword(password), app_password_updated_at: now })
    });
  } catch (error) { throw ownerPasswordTableError(error); }
  await audit({ device_id: session.device ? session.device.id : null, actor: "Owner " + email + (session.device ? " · HP " + session.device.name : " · web"), route: "owner-password", action: "set", status: 200 });
  return res.status(200).json({ ok: true, updatedAt: now, message: "Sandi aplikasi disimpan. Di aplikasi: Masuk dengan email → " + email + " + sandi ini." });
}

async function loginChecker(req, res, body) {
  const username = auth.checkerUsername(body.username);
  const ipLimited = await rateLimit.isLimited("app-login:" + rateLimit.clientIp(req), { limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS });
  const userLimited = username && await rateLimit.isLimited("app-login-user:" + username, { limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS });
  if (ipLimited || userLimited) throw fail(429, "Terlalu banyak percobaan masuk. Coba lagi 15 menit.");
  const password = String(body.password || "");
  if (!username || !password || password.length > 128) throw fail(400, "Isi username dan sandi.");
  const account = await auth.staffCredential(username);
  // Selalu hitung hash supaya username terdaftar tidak bisa ditebak dari waktu respons.
  const valid = await staff.verifyPassword(password, account && account.password_hash || await staff.dummyPasswordHash());
  if (!account || !account.active || !valid) throw fail(401, "Username atau sandi salah.");
  if (account.force_change) throw fail(403, "Buat sandi pribadi dulu di PioAssist web, lalu masuk lagi di aplikasi.");
  const created = await devices.createDevice({ role: "piocheck", username, credential_updated_at: account.updated_at }, body.device || {});
  await audit({ device_id: created.deviceId, actor: "PioCheck " + username, route: "login", action: "login", status: 200 });
  return res.status(200).json({ token: created.token, expiresAt: created.expiresAt, deviceId: created.deviceId, role: "piocheck", name: account.display_name || username, username });
}

// Sesi untuk daftar HP: token HP (aplikasi) atau cookie login web (PioAssist).
async function eitherSession(req) {
  if (devices.bearer(req)) return (await devices.deviceSession(req)).session;
  const web = await auth.verifyAuth(req);
  if (!web || !["owner", "staff"].includes(web.role) || web.force_change) return null;
  return web;
}

async function devicesRoute(req, res, body) {
  const session = await eitherSession(req);
  if (!session) throw fail(401, "Masuk ke PioBot terlebih dahulu.", "signed_out");
  if (req.method === "GET") {
    const result = await devices.listDevices(session);
    const current = session.device && session.device.id;
    return res.status(200).json({ ...result, devices: result.devices.map(d => ({ ...d, current: d.id === current })) });
  }
  if (body.action !== "revoke") throw fail(400, "Aksi tidak dikenal.");
  const by = whoOf(session) + (session.device ? " · HP " + session.device.name : " · web");
  const row = await devices.revokeDevice(session, body.id, by);
  await audit({ device_id: session.device ? session.device.id : null, actor: by, route: "devices", action: "revoke", target: row.id, status: 200 });
  return res.status(200).json({ ok: true, message: "HP " + row.name + " dicabut. Aplikasi di HP itu akan keluar." });
}

// Akun terhubung (menu Akun di aplikasi): Google Kalender/Drive dan ClickUp milik workspace. Hanya Owner.
// Izin Google disimpan di server, jadi sekali dihubungkan berlaku untuk chat web dan aplikasi.
async function integrationsRoute(req, res, body, session, device, who) {
  if (session.role !== "owner") throw fail(403, "Akun terhubung hanya untuk Owner.");
  const workspaceOwner = String(session.email || "").toLowerCase() === auth.OWNER_EMAIL;
  if (req.method === "GET") {
    const [stored, clickup] = await Promise.all([integrations.getStoredGoogleSession().catch(() => null), clickupStatus(null)]);
    return res.status(200).json({
      google: { configured: integrations.config("google").missing.length === 0, connected: Boolean(stored), email: stored && stored.email || null, canConnect: workspaceOwner, ownerEmail: auth.OWNER_EMAIL },
      clickup: { configured: clickup.configured, connected: clickup.connected, user: clickup.user, viaServerToken: clickup.viaServerToken }
    });
  }
  const step = String(body.action || "");
  if (step === "connect-google") {
    if (integrations.config("google").missing.length) throw fail(503, "Login Google belum disetel lengkap di server.");
    if (!workspaceOwner) throw fail(403, "Kalender dan Drive hanya bisa dihubungkan dengan akun Google utama workspace (" + auth.OWNER_EMAIL + "). Masuk dengan akun itu dulu.");
    await audit({ device_id: device.id, actor: who, route: "integrations", action: "connect-google", status: 200 });
    return res.status(200).json({ url: publicUrl() + "/api/google/auth?connect=1&ticket=" + encodeURIComponent(appTicket.issue(session.email)) });
  }
  if (step === "disconnect-google") {
    await integrations.deleteStoredGoogleSession();
    await audit({ device_id: device.id, actor: who, route: "integrations", action: "disconnect-google", status: 200 });
    return res.status(200).json({ ok: true, message: "Google Kalender dan Drive diputus." });
  }
  throw fail(400, "Tindakan tidak dikenal.");
}

// Tangkap kode status jawaban handler lama untuk catatan tindakan.
function recordStatus(res) {
  const status = res.status.bind(res);
  res.status = code => { res.auditStatus = code; return status(code); };
  return res;
}

async function appRoute(action, req, res, body) {
  const { session, device, reason } = await devices.deviceSession(req);
  if (!session) {
    throw reason === "disabled"
      ? fail(401, "Akun ini dinonaktifkan atau sandinya diganti. Masuk lagi.", "signed_out")
      : fail(401, "Sesi HP ini sudah berakhir atau dicabut. Masuk lagi.", "signed_out");
  }
  const who = whoOf(session) + " · HP " + device.name;
  if (action === "me") {
    return res.status(200).json({ role: device.role, email: device.email || null, username: device.username || null, deviceId: device.id, name: device.name, expiresAt: device.expires_at });
  }
  if (action === "logout") {
    await devices.revokeDevice(session, device.id, who);
    await audit({ device_id: device.id, actor: who, route: "logout", action: "logout", status: 200 });
    return res.status(200).json({ ok: true });
  }
  if (action === "fcm") {
    const token = devices.fcmToken(body.fcmToken);
    if (!token) throw fail(400, "Token notifikasi tidak valid.");
    await devices.updateDevice(device.id, { fcm_token: token, ...(body.appVersion ? { app_version: String(body.appVersion).slice(0, 30) } : {}) });
    if (body.installId) await devices.claimInstall(device.id, body.installId).catch(error => console.error("[app] penanda HP gagal disimpan:", error.message));
    return res.status(200).json({ ok: true });
  }
  if (action === "heartbeat") {
    await devices.updateDevice(device.id, { last_seen_at: new Date().toISOString(), ...(body.foreground ? { foreground_at: new Date().toISOString() } : {}) });
    return res.status(200).json({ ok: true });
  }
  if (action === "receipt") {
    const ids = [].concat(body.ids || body.id || []).map(String).filter(id => UUID.test(id)).slice(0, 50);
    if (!ids.length) throw fail(400, "Notifikasi tidak valid.");
    // Hanya tanda terima untuk HP ini sendiri.
    await integrations.supabaseRequest("piobot_app_deliveries?device_id=eq." + device.id + "&received_at=is.null&id=in.(" + ids.join(",") + ")", {
      method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ received_at: new Date().toISOString() })
    });
    return res.status(200).json({ ok: true });
  }
  if (action === "report") {
    if (req.method !== "GET") throw fail(405, "Method tidak didukung.");
    return res.status(200).json(await tickets.report(session));
  }
  if (action === "chat") {
    recordStatus(res);
    const result = await chat.handleAs(session, body, res);
    await audit({ device_id: device.id, actor: who, route: "chat", action: "message", status: res.auditStatus || res.statusCode || 200 });
    return result;
  }
  if (action === "integrations") return await integrationsRoute(req, res, body, session, device, who);
  if (action === "kelas") {
    if (req.method === "GET") {
      const query = new URL(req.url, "http://localhost").searchParams;
      return res.status(200).json(await pengajar.daftar(session, { status: query.get("status") || "perlu", id: query.get("id") || "" }));
    }
    await checkNotificationAction(body, device);
    const result = await pengajar.aksi(session, body);
    await audit({ device_id: device.id, actor: who, route: "kelas", action: String(body.action).slice(0, 30), target: String(body.id).slice(0, 36), status: 200 });
    return res.status(200).json(result);
  }
  if (action === "complaints" || action === "tickets") {
    if (req.method === "POST") await checkNotificationAction(body, device);
    recordStatus(res);
    const result = action === "complaints" ? await handleComplaints(session, req, res) : await tickets.handle(session, req, res);
    if (req.method === "POST") {
      await audit({ device_id: device.id, actor: who, route: action, action: String(body.action || "").slice(0, 30), target: String(body.id || "").slice(0, 36) || null, status: res.auditStatus || res.statusCode || 200 });
    }
    return result;
  }
  throw fail(404, "API aplikasi tidak ditemukan.");
}

module.exports = async function appHandler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const url = new URL(req.url, "http://localhost");
  const action = String(req.query && req.query.__appRoute || url.pathname.replace(/^\/api\/app\/?/, "")).replace(/\/+$/, "");
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const allowed = { config: ["GET"], "login-google": ["POST"], login: ["POST"], logout: ["POST"], me: ["GET"], fcm: ["POST"], heartbeat: ["POST"], receipt: ["POST"], devices: ["GET", "POST"], complaints: ["GET", "POST"], tickets: ["GET", "POST"], report: ["GET"], kelas: ["GET", "POST"], chat: ["POST"], "login-email": ["POST"], "owner-password": ["GET", "POST"], release: ["GET"], integrations: ["GET", "POST"] };
  if (!Object.prototype.hasOwnProperty.call(allowed, action)) return res.status(404).json({ error: "API aplikasi tidak ditemukan." });
  if (!allowed[action].includes(req.method)) return res.status(405).json({ error: "Method tidak didukung." });
  try {
    if (action === "config") return res.status(200).json({ googleClientId: audiences()[0] || "" });
    if (action === "release") {
      const latest = await release.latestRelease();
      if (!latest) return res.status(404).json({ error: "Belum ada APK yang dirilis." });
      return res.status(200).json(latest);
    }
    if (action === "login-google") return await loginGoogle(req, res, body);
    if (action === "login") return await loginChecker(req, res, body);
    if (action === "login-email") return await loginEmail(req, res, body);
    if (action === "owner-password") return await ownerPasswordRoute(req, res, body);
    if (action === "devices") return await devicesRoute(req, res, body);
    return await appRoute(action, req, res, body);
  } catch (error) {
    if (error && error.expose) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    console.error("App API failed", action, error && error.status || error && error.name || "unknown");
    if (action === "kelas") return res.status(503).json({ error: error && error.status === 404 ? "Jalankan supabase/piolearn-chat.sql di Supabase itpio.id dulu." : "Data kelas belum bisa dibuka. Coba lagi sebentar." });
    if (error && error.status === 404) return res.status(503).json({ error: "Jalankan supabase/piobot_app.sql di Supabase SQL Editor dulu." });
    return res.status(503).json({ error: "Server PioBot belum dapat memproses. Coba lagi sebentar." });
  }
};
