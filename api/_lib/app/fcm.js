// Notifikasi ke aplikasi Android lewat Firebase Cloud Messaging (HTTP v1), dengan tanda terima.
// Pesan dikirim sebagai data saja (tanpa blok "notification"), supaya aplikasi sendiri yang memilih saluran
// (Urgent/Hard/Medium/Tugas agen), menyembunyikan isi di layar kunci, dan mengirim "notif diterima".
// Kunci akun layanan Firebase hanya ada di server (FCM_SERVICE_ACCOUNT_B64), tidak pernah ke HP.
const crypto = require("crypto");
const integrations = require("../integrations");

const RESEND_AFTER_MS = 10 * 60_000;
const MAX_ATTEMPTS = 4; // kirim pertama + 3 kali kirim ulang
const LOUD = new Set(["urgent", "hard"]);
let tokenCache = { value: "", until: 0 };

function serviceAccount() {
  const raw = String(process.env.FCM_SERVICE_ACCOUNT_B64 || process.env.FCM_SERVICE_ACCOUNT || "").trim();
  if (!raw) return null;
  try {
    const text = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const account = JSON.parse(text);
    return account.client_email && account.private_key && account.project_id ? account : null;
  } catch {
    return null;
  }
}

function configured() {
  return Boolean(serviceAccount());
}

async function accessToken(account, fetchImpl) {
  if (tokenCache.value && tokenCache.until > Date.now()) return tokenCache.value;
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
    iss: account.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600
  });
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), account.private_key).toString("base64url");
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + signature }),
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw Object.assign(new Error("Token FCM gagal dibuat."), { status: response.status });
  tokenCache = { value: data.access_token, until: Date.now() + (Number(data.expires_in) || 3600) * 1000 - 60_000 };
  return tokenCache.value;
}

// Kirim satu pesan data. Hasil: { ok } atau { ok: false, gone } bila token HP sudah tidak berlaku.
async function sendOne(fcmToken, data, options = {}) {
  const account = options.account || serviceAccount();
  if (!account) return { ok: false, error: "fcm-not-configured" };
  const fetchImpl = options.fetch || fetch;
  const bearer = await accessToken(account, fetchImpl);
  const strings = Object.fromEntries(Object.entries(data).filter(([, v]) => v != null).map(([k, v]) => [k, String(v).slice(0, 1500)]));
  const response = await fetchImpl("https://fcm.googleapis.com/v1/projects/" + encodeURIComponent(account.project_id) + "/messages:send", {
    method: "POST",
    headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
    body: JSON.stringify({ message: { token: fcmToken, data: strings, android: { priority: "HIGH", ttl: "86400s", collapse_key: strings.tag || undefined } } }),
    signal: AbortSignal.timeout(10000)
  });
  if (response.ok) return { ok: true };
  const body = await response.json().catch(() => ({}));
  const code = JSON.stringify(body?.error?.details || body?.error?.status || "");
  return { ok: false, gone: response.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(code), error: "fcm-" + response.status };
}

// HP aktif (belum dicabut, belum kedaluwarsa, punya token FCM). Tabel belum dibuat = belum ada HP.
async function activeDevices(now = new Date()) {
  try {
    return await integrations.supabaseRequest("piobot_app_devices?select=id,role,name,fcm_token,last_seen_at,foreground_at&revoked_at=is.null&fcm_token=not.is.null&expires_at=gt." + encodeURIComponent(now.toISOString())) || [];
  } catch (error) {
    if (error && [400, 404].includes(error.status)) return [];
    throw error;
  }
}

// Siapa menerima apa (spec bagian 1 dan 6). Server yang memilih: PioCheck tidak pernah menerima Urgent.
//   urgent → Owner · hard → Owner + PioCheck · medium → PioCheck (tidak ada HP PioCheck → Owner)
//   task (tugas agen) → Owner + PioCheck · owner (putusan tiket ditahan) → Owner
function devicesFor(priority, devices) {
  const owners = devices.filter(d => d.role === "owner");
  const checkers = devices.filter(d => d.role === "piocheck");
  if (priority === "urgent" || priority === "owner") return owners;
  if (priority === "medium") return checkers.length ? checkers : owners;
  return devices;
}

// Aplikasi terlihat di layar (tanda aktif < 2 menit) → Medium/tugas agen cukup tampil di dalam aplikasi.
// Urgent dan Hard selalu dikirim sebagai notifikasi HP.
function inApp(device, priority, now) {
  return !LOUD.has(priority) && device.foreground_at && now.getTime() - Date.parse(device.foreground_at) < 2 * 60_000;
}

function payloadFor(delivery, message) {
  return {
    id: delivery.id, kind: message.kind, priority: message.priority, title: message.title, body: message.body,
    ref: message.ref || "", version: message.version == null ? "" : message.version, tag: message.tag || message.ref || "",
    summary: message.summary || "", sentAt: delivery.created_at || new Date().toISOString(), inApp: message.inApp ? "1" : ""
  };
}

async function markSent(id, result, attempts) {
  await integrations.supabaseRequest("piobot_app_deliveries?id=eq." + id, {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ attempts, sent_at: new Date().toISOString(), error: result.ok ? null : String(result.error || "gagal").slice(0, 60) })
  });
}

async function forgetToken(deviceId) {
  await integrations.supabaseRequest("piobot_app_devices?id=eq." + deviceId, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ fcm_token: null }) }).catch(() => {});
}

// Kirim satu kabar ke HP yang berhak. Kunci dedupe per HP: kabar yang sama tidak dikirim dua kali.
// message: { key, kind: complaint|ticket, priority: urgent|hard|medium|task|owner, title, body, ref, version, summary }
async function deliver(message, options = {}) {
  if (!options.account && !configured()) return 0;
  const now = options.now || new Date();
  const devices = devicesFor(message.priority, options.devices || await activeDevices(now));
  let sent = 0;
  for (const device of devices) {
    let rows;
    try {
      rows = await integrations.supabaseRequest("piobot_app_deliveries?on_conflict=device_id,dedupe_key", {
        method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
        body: JSON.stringify({ device_id: device.id, dedupe_key: String(message.key).slice(0, 300), priority: message.priority, payload: { ...message, key: undefined } })
      });
    } catch (error) {
      if (error && error.status === 409) continue;
      throw error;
    }
    const delivery = rows && rows[0];
    if (!delivery) continue; // sudah pernah dikirim ke HP ini
    const result = await sendOne(device.fcm_token, payloadFor(delivery, { ...message, inApp: inApp(device, message.priority, now) }), options).catch(error => ({ ok: false, error: error.message }));
    await markSent(delivery.id, result, 1);
    if (result.gone) await forgetToken(device.id);
    if (result.ok) sent += 1;
  }
  return sent;
}

// Urgent/Hard yang belum diterima HP dalam 10 menit dikirim ulang (maksimal 3 kali, hanya kabar 24 jam terakhir).
async function resendPending(options = {}) {
  if (!options.account && !configured()) return 0;
  const now = options.now || new Date();
  let rows;
  try {
    rows = await integrations.supabaseRequest("piobot_app_deliveries?select=id,device_id,priority,payload,attempts,sent_at,created_at&received_at=is.null&priority=in.(urgent,hard)"
      + "&attempts=lt." + MAX_ATTEMPTS + "&sent_at=lt." + encodeURIComponent(new Date(now.getTime() - RESEND_AFTER_MS).toISOString())
      + "&created_at=gt." + encodeURIComponent(new Date(now.getTime() - 86400_000).toISOString()) + "&order=created_at.asc&limit=50") || [];
  } catch (error) {
    if (error && [400, 404].includes(error.status)) return 0;
    throw error;
  }
  if (!rows.length) return 0;
  const devices = new Map((options.devices || await activeDevices(now)).map(d => [d.id, d]));
  let sent = 0;
  for (const row of rows) {
    const device = devices.get(row.device_id);
    if (!device) continue; // HP dicabut atau token FCM hilang
    const result = await sendOne(device.fcm_token, { ...payloadFor(row, row.payload || {}), resend: row.attempts }, options).catch(error => ({ ok: false, error: error.message }));
    await markSent(row.id, result, Number(row.attempts || 0) + 1);
    if (result.gone) await forgetToken(device.id);
    if (result.ok) sent += 1;
  }
  return sent;
}

module.exports = { configured, serviceAccount, sendOne, activeDevices, devicesFor, deliver, resendPending, RESEND_AFTER_MS, _reset: () => { tokenCache = { value: "", until: 0 }; } };
