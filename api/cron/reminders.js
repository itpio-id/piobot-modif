const webpush = require("web-push");
const { googleAccessToken, supabaseConfig, supabaseRequest } = require("../_lib/integrations");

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
  if (!reserved) return false;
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

const DIVISI = { piostudio: "PioStudio", piolearn: "PioLearn", piosales: "PioSales", piobot: "PioBot" };

// Kabar dari PioBot untuk Owner + PioCheck: draf agen siap ACC, agen ragu dan bertanya, atau tugas agen gagal.
// Hanya tiket yang berubah 6 jam terakhir; kunci dedupe memuat updated_at, jadi tiap perubahan dikabarkan sekali.
function ticketNotice(ticket) {
  const divisi = DIVISI[ticket.agent] || "Agen";
  const result = ticket.result && typeof ticket.result === "object" ? ticket.result : {};
  const auto = Boolean(ticket.request && ticket.request.auto);
  if (ticket.status === "failed") {
    return { title: `PioBot · tugas ${divisi} gagal`, body: `${ticket.title}
Cek tiketnya di ACC Gate; bisa dibuat ulang bila perlu.` };
  }
  const questions = Array.isArray(result.questions) ? result.questions.filter(q => typeof q === "string" && q.trim()) : [];
  if (questions.length) {
    const more = questions.length > 1 ? `
(+${questions.length - 1} pertanyaan lain)` : "";
    return { title: `PioBot · ${divisi} butuh jawabanmu`, body: `${ticket.title}
❓ ${questions[0].slice(0, 200)}${more}
Jawab lewat tombol Revisi di ACC Gate.` };
  }
  return { title: `PioBot · draf ${divisi} siap ACC`, body: `${auto ? "Dibuat otomatis: " : ""}${ticket.title}` };
}

async function notifyTickets(subscriptionRows, now) {
  const since = new Date(now.getTime() - 6 * 60 * 60_000).toISOString();
  const tickets = await supabaseRequest("piobot_tickets?select=id,agent,kind,title,request,status,result,updated_at&status=in.(awaiting_acc,failed)&updated_at=gte." + encodeURIComponent(since) + "&order=updated_at.asc&limit=20") || [];
  let sent = 0;
  for (const ticket of tickets) {
    const notice = ticketNotice(ticket);
    const key = `ticket:${ticket.id}:${ticket.status}:${ticket.updated_at}`;
    if (await sendToOwner(subscriptionRows, key, "ticket-" + ticket.status, ticket.id, { ...notice, url: "/acc", tag: "piobot-ticket-" + ticket.id })) sent += 1;
  }
  return sent;
}

// Keluhan pelanggan yang dialihkan PioBot ke Admin: kabar ke Owner + PioCheck, sekali per alihan.
async function notifyComplaints(subscriptionRows, now) {
  const since = new Date(now.getTime() - 6 * 60 * 60_000).toISOString();
  const rows = await supabaseRequest("piobot_complaints?select=id,code,name,service,escalation_reason,escalated_at&status=eq.menunggu_admin&escalated_at=gte." + encodeURIComponent(since) + "&order=escalated_at.asc&limit=20") || [];
  let sent = 0;
  for (const row of rows) {
    const who = row.name ? row.name + (row.service ? " · " + row.service : "") : (row.service || "Pengunjung");
    const payload = { title: `PioBot · keluhan ${row.code} butuh Admin`, body: `${who}
Alasan: ${row.escalation_reason || "dialihkan"}
Buka Keluhan di ACC Gate untuk membalas.`, url: "/acc#keluhan", tag: "piobot-keluhan-" + row.id };
    if (await sendToOwner(subscriptionRows, `complaint:${row.id}:${row.escalated_at}`, "complaint", row.id, payload)) sent += 1;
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
  const vapidPublic = String(process.env.VAPID_PUBLIC_KEY || "");
  const vapidPrivate = String(process.env.VAPID_PRIVATE_KEY || "");
  const database = supabaseConfig();
  if (!database.url || !database.key || !vapidPublic || !vapidPrivate) return res.status(503).json({ ok: false, configured: false, error: "Pengingat belum disetel. Periksa Supabase URL/service role key dan kunci VAPID di Vercel." });
  try {
    webpush.setVapidDetails(String(process.env.VAPID_SUBJECT || "mailto:itpio@itpio.id"), vapidPublic, vapidPrivate);
    const allRows = await supabaseRequest("piobot_push_subscriptions?select=endpoint,subscription,role") || [];
    if (!allRows.length) {
      await pingHealth(false);
      return res.status(200).json({ ok: true, sent: 0, reason: "Belum ada perangkat pemilik yang berlangganan." });
    }
    const now = new Date();
    // Kabar tiket dulu, supaya tetap terkirim walau Google Kalender sedang bermasalah.
    let ticketsSent = 0;
    try {
      ticketsSent = await notifyTickets(allRows, now);
    } catch (error) {
      console.error("Ticket notices failed", error && error.status || error && error.name || "unknown");
    }
    try {
      ticketsSent += await notifyComplaints(allRows, now);
    } catch (error) {
      console.error("Complaint notices failed", error && error.status || error && error.name || "unknown");
    }
    // Kalender Owner hanya ke perangkat Owner, tidak ke PioCheck.
    const rows = allRows.filter(row => (row.role || "owner") === "owner");
    if (!rows.length) {
      await pingHealth(false);
      return res.status(200).json({ ok: true, sent: ticketsSent, tickets: ticketsSent });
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
    return res.status(200).json({ ok: true, sent, tickets: ticketsSent });
  } catch (error) {
    console.error("Reminder cron failed", error && error.status || error && error.name || "unknown");
    await pingHealth(true);
    return res.status(503).json({ error: "Pengingat belum dapat diproses. Periksa koneksi Google dan setup server." });
  }
};
