const webpush = require("web-push");
const { googleAccessToken, supabaseConfig, supabaseRequest } = require("../_lib/integrations");
const { approvalPolicy } = require("../_lib/acc/rules");
const fcm = require("../_lib/app/fcm");
const alerts = require("../_lib/alerts");
const learn = require("../_lib/learn/store");
const pengajar = require("../_lib/learn/pengajar");

const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const TZ = "Asia/Jakarta";

function allowed(req) {
  const secret = String(process.env.CRON_SECRET || "");
  const given = String(req.headers.authorization || "");
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return Boolean(secret && a.length === b.length && require("crypto").timingSafeEqual(a, b));
}

function jakartaParts(date) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function localDateToUtc(year, month, day, hour = 0) {
  // Asia/Jakarta is UTC+7 and has no daylight-saving transition.
  return new Date(Date.UTC(year, month - 1, day, hour - 7));
}

async function getCalendar(access, start, end) {
  const url = new URL(CALENDAR);
  url.search = new URLSearchParams({ timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "100" }).toString();
  const response = await fetch(url, { headers: { Authorization: `Bearer ${access}` } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("Google Calendar gagal dibaca.");
  return data.items || [];
}

async function reserveNotice(key, kind, eventId) {
  try {
    await supabaseRequest("piobot_notification_log", {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ dedupe_key: key, kind, event_id: eventId || null })
    });
    return true;
  } catch (error) {
    if (error && (error.status === 409 || error.status === 23505)) return false;
    throw error;
  }
}

async function removeNotice(key) {
  await supabaseRequest("piobot_notification_log?dedupe_key=eq." + encodeURIComponent(key), { method: "DELETE", headers: { Prefer: "return=minimal" } }).catch(() => {});
}

async function sendToOwner(subscriptionRows, key, kind, eventId, payload) {
  const reserved = await reserveNotice(key, kind, eventId);
  if (!reserved) return null; // sudah pernah dikirim (null = bukan gagal)
  let sent = false;
  for (const row of subscriptionRows) {
    try {
      await webpush.sendNotification(row.subscription, JSON.stringify(payload));
      sent = true;
    } catch (error) {
      const status = Number(error && error.statusCode || 0);
      if ([404, 410].includes(status)) {
        await supabaseRequest("piobot_push_subscriptions?endpoint=eq." + encodeURIComponent(row.endpoint), { method: "DELETE", headers: { Prefer: "return=minimal" } }).catch(() => {});
      }
    }
  }
  if (!sent) await removeNotice(key);
  return sent;
}

// Kabar ke aplikasi Android (FCM). Gagal kirim ke HP tidak menghentikan kabar lewat browser.
async function toApp(appDevices, message, now) {
  if (!appDevices || !appDevices.length) return 0;
  try {
    return await fcm.deliver(message, { devices: appDevices, now });
  } catch (error) {
    console.error("App notice failed", error && error.status || error && error.name || "unknown");
    return 0;
  }
}

const DIVISI = { piostudio: "PioStudio", piolearn: "PioLearn", piosales: "PioSales", piobot: "PioBot" };

// Kabar dari PioBot untuk Owner + PioCheck: draf agen siap ACC, agen ragu dan bertanya, atau tugas agen gagal.
// Hanya tiket yang berubah 6 jam terakhir; kunci dedupe memuat updated_at, jadi tiap perubahan dikabarkan sekali.
function ticketNotice(ticket) {
  const divisi = DIVISI[ticket.agent] || "Agen";
  const result = ticket.result && typeof ticket.result === "object" ? ticket.result : {};
  const auto = Boolean(ticket.request && ticket.request.auto);
  if (ticket.status === "failed") {
    return { title: `PioBot · tugas ${divisi} gagal`, body: `${ticket.title}
Cek pengajuannya di ACC Gate; bisa dibuat ulang bila perlu.` };
  }
  if (ticket.status === "ditahan_owner") {
    const type = ticket.hold && ticket.hold.type === "konflik" ? "dua arahan bertentangan" : "usulan perubahan dari PioCheck";
    return { title: "PioBot · butuh putusan Owner", body: `${ticket.title}
Ada ${type}. Pekerjaan ditahan sampai diputuskan di ACC Gate.` };
  }
  const questions = Array.isArray(result.questions) ? result.questions.filter(q => typeof q === "string" && q.trim()) : [];
  if (questions.length) {
    const more = questions.length > 1 ? `
(+${questions.length - 1} pertanyaan lain)` : "";
    return { title: `PioBot · ${divisi} butuh jawabanmu`, body: `${ticket.title}
❓ ${questions[0].slice(0, 200)}${more}
Jawab lewat tombol Revisi di ACC Gate.` };
  }
  const need = approvalPolicy(ticket).need;
  const who = need === "owner" ? "\nHanya Owner yang bisa meng-ACC." : need === "both" ? "\nPerlu PioCheck (isi) dan Owner (versi final + penerima)." : "";
  return { title: `PioBot · draf ${divisi} siap ACC`, body: `${auto ? "Dibuat otomatis: " : ""}${ticket.title}${who}` };
}

// Ringkasan draf untuk notifikasi HP, supaya tidak menyetujui tanpa membaca (spec bagian 6).
function draftSummary(ticket) {
  const content = ticket.result && typeof ticket.result === "object" ? String(ticket.result.content || "") : "";
  return content.replace(/[#*_`>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
}

async function notifyTickets(subscriptionRows, now, appDevices) {
  const since = new Date(now.getTime() - 6 * 60 * 60_000).toISOString();
  // select=* supaya tetap jalan sebelum dan sesudah kolom version/hold ditambahkan.
  const tickets = await supabaseRequest("piobot_tickets?select=*&status=in.(awaiting_acc,failed,ditahan_owner)&updated_at=gte." + encodeURIComponent(since) + "&order=updated_at.asc&limit=20") || [];
  let sent = 0;
  for (const ticket of tickets) {
    const notice = ticketNotice(ticket);
    const key = `ticket:${ticket.id}:${ticket.status}:${ticket.updated_at}`;
    // Putusan atas tiket yang ditahan hanya urusan Owner.
    const ownerOnly = ticket.status === "ditahan_owner";
    const appSent = await toApp(appDevices, {
      key, kind: "ticket", priority: ownerOnly ? "owner" : "task", title: notice.title, body: notice.body.replace(/ di ACC Gate/g, ""),
      ref: ticket.id, version: ticket.version, tag: "ticket-" + ticket.id, summary: ticket.status === "awaiting_acc" ? draftSummary(ticket) : ""
    }, now);
    const targets = ownerOnly ? subscriptionRows.filter(row => (row.role || "owner") === "owner") : subscriptionRows;
    if (!targets.length) { if (appSent) sent += 1; continue; }
    if (await sendToOwner(targets, key, "ticket-" + ticket.status, ticket.id, { ...notice, url: "/acc", tag: "piobot-ticket-" + ticket.id }) || appSent) sent += 1;
  }
  return sent;
}

// Tiket keluhan v2 (spec-v2-prioritas-apk.md):
//   Urgent → Owner saja, kapan saja; belum dibuka 30 menit (jam 08–21) → diingatkan ulang sekali.
//   Hard   → Owner + PioCheck, kapan saja.
//   Medium → PioCheck, 08.00–21.00 WIB; di luar jam itu ditahan sampai 08.00 (notified_at tetap kosong).
//   Low    → tidak dikabarkan (masuk laporan harian).
const PRIORITY_LABEL = { urgent: "URGENT", hard: "Hard", medium: "Medium" };

function complaintTargets(priority, subscriptionRows) {
  const owners = subscriptionRows.filter(row => (row.role || "owner") === "owner");
  // HP PioCheck disimpan dengan peran "piocheck" (api/_lib/push/subscriptions.js).
  const checkers = subscriptionRows.filter(row => row.role === "piocheck" || row.role === "staff");
  if (priority === "urgent") return owners;
  if (priority === "hard") return subscriptionRows;
  // Medium untuk PioCheck; bila belum ada HP PioCheck terdaftar, ke Owner supaya tidak hilang.
  return checkers.length ? checkers : owners;
}

function complaintPayload(row, reminder) {
  const who = row.name ? row.name + (row.service ? " · " + row.service : "") : (row.service || "Pengunjung");
  const level = PRIORITY_LABEL[row.priority] || "Medium";
  const why = row.priority_reason || row.escalation_reason || "dialihkan";
  return {
    title: `${reminder ? "Pengingat · " : ""}PioBot · ${level} ${row.code}`,
    body: [who, `${row.priority === "urgent" ? "Calon pembeli" : "Alasan"}: ${why}`, row.whatsapp ? "WA tercatat" : "", "Buka Keluhan di ACC Gate."].filter(Boolean).join("\n"),
    url: "/acc#keluhan", tag: "piobot-keluhan-" + row.id
  };
}

function complaintAppMessage(row, reminder, key) {
  const web = complaintPayload(row, reminder);
  return { key, kind: "complaint", priority: row.priority, title: web.title, body: web.body.replace(/\nBuka Keluhan di ACC Gate\.$/, ""), ref: row.id, tag: "complaint-" + row.id };
}

async function notifyComplaints(subscriptionRows, now, appDevices) {
  const since = new Date(now.getTime() - 3 * 86400_000).toISOString();
  const hour = Number(jakartaParts(now).hour);
  const daytime = hour >= 8 && hour < 21;
  let rows;
  try {
    rows = await supabaseRequest("piobot_complaints?select=id,code,name,service,whatsapp,status,priority,priority_reason,escalation_reason,escalated_at,notified_at,renotified_at,seen_at,first_response_at&status=in.(bot,menunggu_admin)&priority=in.(urgent,hard,medium)&updated_at=gte." + encodeURIComponent(since) + "&order=updated_at.asc&limit=50") || [];
  } catch (error) {
    if (!(error?.status === 400 && /column/i.test(String(error.message || "")))) throw error;
    // Kolom prioritas belum dibuat (piobot_keluhan_v2.sql belum dijalankan): cara lama, semua alihan = Hard.
    const old = await supabaseRequest("piobot_complaints?select=id,code,name,service,whatsapp,escalation_reason,escalated_at&status=eq.menunggu_admin&escalated_at=gte." + encodeURIComponent(new Date(now.getTime() - 6 * 3600_000).toISOString()) + "&order=escalated_at.asc&limit=20") || [];
    let sent = 0;
    for (const row of old) {
      if (await sendToOwner(subscriptionRows, `complaint:${row.id}:${row.escalated_at}`, "complaint", row.id, complaintPayload({ ...row, priority: "hard" }, false))) sent += 1;
    }
    return sent;
  }
  let sent = 0;
  for (const row of rows) {
    const targets = complaintTargets(row.priority, subscriptionRows);
    const phones = appDevices && appDevices.length ? fcm.devicesFor(row.priority, appDevices) : [];
    if (!targets.length && !phones.length) continue;
    if (!row.notified_at) {
      if (row.priority === "medium" && !daytime) continue;
      const key = `complaint:${row.id}:${row.priority}:${row.escalated_at || "bot"}`;
      const appSent = phones.length ? await toApp(phones, complaintAppMessage(row, false, key), now) : 0;
      const result = targets.length ? await sendToOwner(targets, key, "complaint-" + row.priority, row.id, complaintPayload(row, false)) : null;
      if (result || appSent) sent += 1;
      if (result !== false || appSent) await supabaseRequest("piobot_complaints?id=eq." + row.id, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ notified_at: now.toISOString() }) });
      continue;
    }
    const waited = now.getTime() - new Date(row.notified_at).getTime();
    if (row.priority === "urgent" && daytime && !row.seen_at && !row.first_response_at && !row.renotified_at && waited >= 30 * 60_000) {
      const key = `complaint:${row.id}:urgent:reminder:${row.notified_at}`;
      const appSent = phones.length ? await toApp(phones, complaintAppMessage(row, true, key), now) : 0;
      const result = targets.length ? await sendToOwner(targets, key, "complaint-reminder", row.id, complaintPayload(row, true)) : null;
      if (result || appSent) sent += 1;
      if (result !== false || appSent) await supabaseRequest("piobot_complaints?id=eq." + row.id, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ renotified_at: now.toISOString() }) });
    }
  }
  return sent;
}

// Lapor ke healthchecks.io (opsional) supaya Owner diberi tahu bila jadwal berhenti atau gagal.
async function pingHealth(failed) {
  const url = String(process.env.HEALTHCHECK_REMINDERS_URL || "").trim().replace(/\/+$/, "");
  if (!/^https:\/\//.test(url)) return;
  await fetch(failed ? url + "/fail" : url, { method: "GET", signal: AbortSignal.timeout(5000) }).catch(() => {});
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Method tidak didukung." });
  if (!allowed(req)) return res.status(401).json({ error: "Cron tidak terautentikasi." });
  // Pertanyaan kelas yang belum sempat dijawab PioLearn. Tidak ditunggu, supaya pengingat tidak ikut lambat.
  // Setelah itu, yang menunggu pengajar dikabarkan ke HP.
  if (learn.siap()) {
    learn.antrean().catch(error => console.error("PioLearn queue failed", error && (error.status || error.name) || "unknown"))
      .then(() => pengajar.kabari()).catch(error => console.error("PioLearn notice failed", error && (error.status || error.name) || "unknown"));
  }
  const vapidPublic = String(process.env.VAPID_PUBLIC_KEY || "");
  const vapidPrivate = String(process.env.VAPID_PRIVATE_KEY || "");
  const database = supabaseConfig();
  const vapid = Boolean(vapidPublic && vapidPrivate);
  const appReady = fcm.configured();
  if (!database.url || !database.key || (!vapid && !appReady)) return res.status(503).json({ ok: false, configured: false, error: "Pengingat belum disetel. Periksa Supabase URL/service role key, kunci VAPID, atau FCM_SERVICE_ACCOUNT_B64." });
  try {
    if (vapid) webpush.setVapidDetails(String(process.env.VAPID_SUBJECT || "mailto:itpio@itpio.id"), vapidPublic, vapidPrivate);
    const now = new Date();
    const allRows = vapid ? await supabaseRequest("piobot_push_subscriptions?select=endpoint,subscription,role") || [] : [];
    // HP yang login di aplikasi Android PioBot (supabase/piobot_app.sql).
    let appDevices = [];
    if (appReady) {
      try { appDevices = await fcm.activeDevices(now); }
      catch (error) { console.error("App devices unavailable", error && error.status || "unknown"); }
    }
    // Urgent/Hard yang belum diterima HP 10 menit: kirim ulang.
    let resent = 0;
    if (appDevices.length) {
      try { resent = await fcm.resendPending({ now, devices: appDevices }); }
      catch (error) { console.error("App resend failed", error && error.status || "unknown"); }
    }
    // Alert error aplikasi (n8n gagal, chat/API error berulang) → HP Owner, sekali per alert.
    let alertsSent = 0;
    if (appDevices.length) {
      try { alertsSent = await alerts.notifyAlerts(appDevices, now); }
      catch (error) { console.error("System alerts failed", error && error.status || "unknown"); }
    }
    if (!allRows.length && !appDevices.length) {
      await pingHealth(false);
      return res.status(200).json({ ok: true, sent: 0, reason: "Belum ada perangkat pemilik yang berlangganan." });
    }
    // Kabar tiket dulu, supaya tetap terkirim walau Google Kalender sedang bermasalah.
    let ticketsSent = 0;
    try {
      ticketsSent = await notifyTickets(allRows, now, appDevices);
    } catch (error) {
      console.error("Ticket notices failed", error && error.status || error && error.name || "unknown");
    }
    try {
      ticketsSent += await notifyComplaints(allRows, now, appDevices);
    } catch (error) {
      console.error("Complaint notices failed", error && error.status || error && error.name || "unknown");
    }
    // Kalender Owner hanya ke perangkat Owner, tidak ke PioCheck.
    const rows = allRows.filter(row => (row.role || "owner") === "owner");
    if (!rows.length) {
      await pingHealth(false);
      return res.status(200).json({ ok: true, sent: ticketsSent, tickets: ticketsSent, resent, alerts: alertsSent });
    }
    const access = await googleAccessToken({ headers: {} }, null);
    const horizon = await getCalendar(access, new Date(now.getTime() - 2 * 60_000), new Date(now.getTime() + 2 * 60 * 60_000));
    let sent = ticketsSent;

    for (const event of horizon) {
      const startText = event.start && event.start.dateTime;
      if (!startText) continue;
      const start = new Date(startText);
      const minutes = (start.getTime() - now.getTime()) / 60_000;
      // Accept a wider delivery window for external schedulers that may drift a few minutes.
      if (minutes < 45 || minutes > 75) continue;
      const key = `event:${event.id}:${start.toISOString()}`;
      const title = event.summary || "Acara kalender";
      if (await sendToOwner(rows, key, "event-reminder", event.id, {
        title: "Pengingat acara satu jam lagi",
        body: `${title} · ${start.toLocaleString("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })} WIB`,
        url: "/"
      })) sent += 1;
    }

    const local = jakartaParts(now);
    // The dedupe key below makes this safe when the scheduler calls more than once in this hour.
    if (local.weekday === "Sun" && local.hour === "19") {
      const year = Number(local.year), month = Number(local.month), day = Number(local.day);
      const nextMonday = new Date(Date.UTC(year, month - 1, day + 1));
      const weekEnd = new Date(nextMonday.getTime() + 7 * 86400000);
      const weekEvents = await getCalendar(access, localDateToUtc(nextMonday.getUTCFullYear(), nextMonday.getUTCMonth() + 1, nextMonday.getUTCDate()), localDateToUtc(weekEnd.getUTCFullYear(), weekEnd.getUTCMonth() + 1, weekEnd.getUTCDate()));
      const agenda = weekEvents.slice(0, 8).map(event => {
        const value = event.start && (event.start.dateTime || event.start.date);
        const date = value ? new Date(value) : null;
        return date ? `${date.toLocaleDateString("id-ID", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" })} ${date.toLocaleTimeString("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })} · ${event.summary || "Tanpa judul"}` : event.summary || "Tanpa judul";
      });
      const key = `weekly:${local.year}-${local.month}-${local.day}`;
      if (await sendToOwner(rows, key, "weekly-summary", null, {
        title: "Agenda tim minggu ini",
        body: agenda.length ? agenda.join("\n").slice(0, 1500) : "Belum ada acara terjadwal untuk Senin sampai Minggu mendatang.",
        url: "/"
      })) sent += 1;
    }
    await pingHealth(false);
    return res.status(200).json({ ok: true, sent, tickets: ticketsSent, resent, alerts: alertsSent });
  } catch (error) {
    console.error("Reminder cron failed", error && error.status || error && error.name || "unknown");
    await pingHealth(true);
    return res.status(503).json({ error: "Pengingat belum dapat diproses. Periksa koneksi Google dan setup server." });
  }
};

module.exports.notifyComplaints = notifyComplaints;
module.exports.notifyTickets = notifyTickets;
