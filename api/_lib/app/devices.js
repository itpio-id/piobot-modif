// Sesi aplikasi Android: satu token per HP, berlaku 30 hari. Token hanya disimpan di HP (Android Keystore);
// server menyimpan hash SHA-256-nya di piobot_app_devices, jadi HP bisa dicabut dari PioAssist web kapan saja.
const crypto = require("crypto");
const integrations = require("../integrations");
const auth = require("../auth");

const SESSION_DAYS = 30;
const SEEN_EVERY_MS = 60_000;
const STALE_MS = 24 * 3600_000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const hash = token => crypto.createHash("sha256").update(String(token)).digest("hex");

function clean(value, max) {
  return String(value == null ? "" : value).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

// Penanda HP (hash ANDROID_ID dari aplikasi): sama untuk satu HP walau aplikasi dipasang ulang atau akun berganti.
function installId(value) {
  const id = String(value || "").trim().toLowerCase();
  return /^[0-9a-f]{32,64}$/.test(id) ? id : null;
}
// Kolom install_id belum dibuat (SQL belum dijalankan): fitur "satu HP satu sesi" dilewati, login tetap jalan.
const noInstallColumn = error => /install_id/.test(String(error && error.message || ""));

function fcmToken(value) {
  const token = String(value || "").trim();
  return /^[\w:.-]{20,4096}$/.test(token) ? token : null;
}

// Buat sesi HP baru. account: { role: "owner", email } atau { role: "piocheck", username, credential_updated_at }.
async function createDevice(account, device = {}) {
  const token = "pio_" + crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  const record = {
    token_hash: hash(token), role: account.role, email: account.email || null, username: account.username || null,
    credential_updated_at: account.credential_updated_at || null, name: clean(device.name, 60) || "HP Android",
    app_version: clean(device.appVersion, 30) || null, fcm_token: fcmToken(device.fcmToken), expires_at: expires
  };
  const install = installId(device.installId);
  const insert = body => integrations.supabaseRequest("piobot_app_devices", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(body) });
  let rows;
  try { rows = await insert(install ? { ...record, install_id: install } : record); }
  catch (error) { if (!install || !noInstallColumn(error)) throw error; rows = await insert(record); }
  const row = rows && rows[0];
  if (!row) throw Object.assign(new Error("HP gagal didaftarkan."), { status: 503 });
  if (install && row.install_id) await retireOtherSessions(row.id, install);
  return { token, expiresAt: expires, deviceId: row.id, row };
}

function bearer(req) {
  const match = /^Bearer\s+(pio_[\w-]{20,100})$/.exec(String(req.headers && req.headers.authorization || ""));
  return match ? match[1] : "";
}

// Sesi dari token HP, dengan bentuk yang sama dengan sesi web supaya aturan hak di tickets.js dan admin.js berlaku.
// Hasil null + reason: signed_out (token tidak ada/dicabut/kedaluwarsa) atau disabled (akun dinonaktifkan).
async function deviceSession(req) {
  const token = bearer(req);
  if (!token) return { session: null, reason: "signed_out" };
  const rows = await integrations.supabaseRequest("piobot_app_devices?select=*&limit=1&token_hash=eq." + hash(token));
  const device = rows && rows[0];
  if (!device || device.revoked_at || Date.parse(device.expires_at) <= Date.now()) return { session: null, reason: "signed_out" };
  let session = null;
  if (device.role === "owner") {
    if (await auth.ownerEnabled(device.email)) session = { role: "owner", email: device.email };
  } else {
    const current = await auth.staffCredential(device.username);
    // Sandi PioCheck diganti/direset atau akun dinonaktifkan = semua HP-nya keluar.
    if (current && current.active && !current.force_change && current.updated_at === device.credential_updated_at) session = { role: "staff", username: device.username };
  }
  if (!session) return { session: null, reason: "disabled" };
  if (Date.now() - Date.parse(device.last_seen_at || 0) > SEEN_EVERY_MS) {
    await integrations.supabaseRequest("piobot_app_devices?id=eq." + device.id, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ last_seen_at: new Date().toISOString() }) }).catch(() => {});
  }
  return { session: { ...session, device: { id: device.id, name: device.name, role: device.role } }, device };
}

// Satu HP = satu sesi aktif: login baru di HP yang sama (mis. dulu PioCheck, sekarang Owner, atau aplikasi
// dipasang ulang) mencabut sesi lama HP itu, jadi daftar "HP terdaftar" tidak berisi HP yang sama dua kali.
async function retireOtherSessions(id, install) {
  const rows = await integrations.supabaseRequest("piobot_app_devices?install_id=eq." + install + "&revoked_at=is.null&id=neq." + id, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ revoked_at: new Date().toISOString(), revoked_by: "login baru di HP yang sama", fcm_token: null })
  });
  return rows ? rows.length : 0;
}

// Sesi yang dibuat sebelum aplikasi mengirim penanda HP: simpan penandanya, lalu rapikan sesi lama HP itu.
async function claimInstall(id, value) {
  const install = installId(value);
  if (!install) return 0;
  try {
    await integrations.supabaseRequest("piobot_app_devices?id=eq." + id, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ install_id: install }) });
    return await retireOtherSessions(id, install);
  } catch (error) {
    if (noInstallColumn(error)) return 0;
    throw error;
  }
}

async function updateDevice(id, changes) {
  await integrations.supabaseRequest("piobot_app_devices?id=eq." + id, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(changes) });
}

function deviceView(row, now = Date.now()) {
  const seen = Date.parse(row.last_seen_at || row.created_at);
  return {
    id: row.id, role: row.role, who: row.role === "owner" ? "Owner" : "PioCheck " + (row.username || ""), name: row.name,
    appVersion: row.app_version || "", createdAt: row.created_at, lastSeenAt: row.last_seen_at, expiresAt: row.expires_at,
    notifications: Boolean(row.fcm_token), stale: now - seen > STALE_MS
  };
}

// Daftar HP: Owner melihat semua, PioCheck hanya HP miliknya. Ditambah peringatan bila HP Owner tidak aktif 24 jam.
async function listDevices(session) {
  const filter = session.role === "owner" ? "" : "&role=eq.piocheck&username=eq." + encodeURIComponent(session.username);
  const rows = await integrations.supabaseRequest("piobot_app_devices?select=id,role,username,name,app_version,fcm_token,created_at,last_seen_at,expires_at&revoked_at=is.null&expires_at=gt." + encodeURIComponent(new Date().toISOString()) + filter + "&order=last_seen_at.desc") || [];
  const devices = rows.map(r => deviceView(r));
  const owners = devices.filter(d => d.role === "owner");
  let warning = "";
  if (session.role === "owner") {
    if (!owners.length) warning = "Belum ada HP Owner yang login di aplikasi PioBot.";
    else if (owners.every(d => d.stale || !d.notifications)) warning = "HP Owner tidak menerima notifikasi: aplikasi tidak terlihat aktif 24 jam terakhir.";
  }
  return { devices, warning };
}

// Cabut HP. Owner boleh mencabut HP mana pun; PioCheck hanya HP miliknya sendiri.
async function revokeDevice(session, id, by) {
  if (!ID.test(String(id || ""))) throw Object.assign(new Error("HP tidak valid."), { expose: true, status: 400 });
  const own = session.role === "owner" ? "" : "&role=eq.piocheck&username=eq." + encodeURIComponent(session.username);
  const rows = await integrations.supabaseRequest("piobot_app_devices?id=eq." + id + "&revoked_at=is.null" + own, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ revoked_at: new Date().toISOString(), revoked_by: String(by).slice(0, 80), fcm_token: null })
  });
  if (!rows || !rows.length) throw Object.assign(new Error("HP tidak ditemukan atau sudah dicabut."), { expose: true, status: 404 });
  return rows[0];
}

module.exports = { SESSION_DAYS, createDevice, claimInstall, installId, deviceSession, updateDevice, listDevices, revokeDevice, deviceView, fcmToken, hash, bearer };
