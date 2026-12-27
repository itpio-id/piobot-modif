// Pengajuan agen PioAssist + ACC Gate untuk Owner dan PioCheck (Admin).
// Ke Owner/PioCheck hasil agen disebut "pengajuan"; "tiket" hanya untuk keluhan pelanggan itpio.id.
// Agen (n8n + Hermes) memproses tiket lewat RPC piobot_agent_* di Supabase; endpoint ini
// hanya untuk manusia: membuat tiket, melihat hasil draf, dan memberi ACC / revisi / tolak.
// Siapa boleh meng-ACC apa diputuskan di api/_lib/acc/rules.js (ditolak server, bukan hanya disembunyikan).
const { requireRole } = require("./_lib/auth");
const { supabaseRequest } = require("./_lib/integrations");
const rules = require("./_lib/acc/rules");
const { dailyReport } = require("./_lib/acc/report");
const pantau = require("./_lib/learn/pantau");

const { KINDS, AGENT_OF } = rules;
const ACTIONS = { approve: "approved", revise: "revision", reject: "rejected" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = new Set(["new", "processing", "awaiting_acc", "revision", "approved", "finalizing", "done", "rejected", "failed", "ditahan_owner"]);
const NEEDS_MIGRATION = "Jalankan supabase/piobot_blueprint_acc.sql di Supabase SQL Editor dulu.";
const WHO = { owner: "Owner", piocheck: "PioCheck" };

function actorOf(session) {
  return session.role === "owner" ? "owner" : "piocheck";
}

function clean(value, max) {
  return String(value == null ? "" : value).replace(/\u0000/g, "").trim().slice(0, max);
}

function fail(status, message) {
  return Object.assign(new Error(message), { expose: true, status });
}

// Kolom version/acc/hold/recipients baru ada setelah piobot_blueprint_acc.sql dijalankan.
const migrated = row => row.version !== undefined && row.version !== null;

function approvalsOf(row) {
  const acc = row.acc || {};
  const current = who => acc[who] && acc[who].version === row.version ? acc[who] : null;
  return { owner: current("owner"), piocheck: current("piocheck") };
}

function ticketView(row, events, actor, followed) {
  const policy = rules.approvalPolicy(row);
  const approvals = approvalsOf(row);
  return {
    id: row.id,
    agent: row.agent,
    kind: row.kind,
    kindLabel: KINDS[row.kind] || row.kind,
    title: row.title,
    request: row.request || {},
    status: row.status,
    result: row.result || null,
    revisionNote: row.revision_note || "",
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version || 0,
    recipients: Array.isArray(row.recipients) ? row.recipients : [],
    hold: row.hold || null,
    approvals: { owner: Boolean(approvals.owner), piocheck: Boolean(approvals.piocheck) },
    policy,
    canApprove: policy.need !== "owner" || actor === "owner",
    forwarded: Boolean(followed && followed.has(row.id)),
    events: (events || []).map(e => ({ actor: e.actor, action: e.action, note: e.note || "", at: e.created_at, version: e.version == null ? null : Number(e.version) }))
  };
}

async function logEvent(ticketId, actor, action, note, data) {
  await supabaseRequest("piobot_ticket_events", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ ticket_id: ticketId, actor, action, note: note ? String(note).slice(0, 2000) : null, ...(data ? { data } : {}) })
  });
}

async function findTicket(id) {
  const rows = await supabaseRequest("piobot_tickets?select=*&id=eq." + id + "&limit=1");
  const row = rows && rows[0];
  if (!row) throw fail(404, "Pengajuan tidak ditemukan.");
  return row;
}

async function eventsOf(id) {
  return await supabaseRequest("piobot_ticket_events?select=ticket_id,actor,action,note,created_at&order=created_at.asc&ticket_id=eq." + id) || [];
}

// Ubah tiket hanya bila belum disentuh orang lain sejak dibaca (cek di query = atomik).
async function change(row, guard, patch) {
  const unchanged = row.updated_at ? "&updated_at=eq." + encodeURIComponent(row.updated_at) : "";
  const rows = await supabaseRequest("piobot_tickets?id=eq." + row.id + "&" + guard + unchanged, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() })
  });
  if (!rows || !rows.length) throw fail(409, "Pengajuan baru saja berubah. Muat ulang lalu coba lagi.");
  return rows[0];
}

async function holdForOwner(row, type, items) {
  const updated = await change(row, "status=eq." + row.status, { status: "ditahan_owner", hold: { type, from: row.status, items } });
  const mine = items[items.length - 1];
  await logEvent(row.id, mine.actor, "tahan:" + type, mine.text || mine.action, { version: row.version });
  return updated;
}

// PioBot meneruskan brief yang sudah di-ACC ke PSMedia (sekali per tiket).
async function forwardToMedia(row) {
  const existing = await supabaseRequest("piobot_tickets?select=id&kind=eq.psmedia&request->>source_ticket=eq." + row.id + "&limit=1");
  if (existing && existing.length) return null;
  const source = row.request || {};
  const draft = clean(row.result && row.result.content, 3400);
  const request = {
    brief: "Lanjutan brief yang sudah di-ACC" + (row.version ? " (versi " + row.version + ")" : "") + ". Susun aset sesuai draf berikut:\n\n" + draft,
    channel: source.channel || "TikTok + YouTube Shorts",
    audience: source.audience || "",
    deadline: source.deadline || "",
    source_ticket: row.id,
    source_version: row.version || null
  };
  const rows = await supabaseRequest("piobot_tickets", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ agent: "piostudio", kind: "psmedia", title: ("Aset · " + row.title).slice(0, 200), request, created_by: "piobot" })
  });
  const next = rows && rows[0];
  if (next) {
    await logEvent(next.id, "piobot", "create", "Diteruskan PioBot setelah ACC brief: " + row.title);
    await logEvent(row.id, "piobot", "lanjut:psmedia", "Pengajuan PSMedia dibuat.", { version: row.version, next_ticket: next.id });
  }
  return next;
}

// ACC satu orang atas versi yang sedang ditinjau. Materi PioLearn butuh dua ACC.
async function approve(row, actor, note, forward) {
  const policy = rules.approvalPolicy(row);
  if (policy.need === "owner" && actor !== "owner") throw fail(403, policy.reason);
  const patch = {};
  let complete = true;
  if (row.kind === "plmateri" && !migrated(row)) {
    if (actor !== "owner") throw fail(403, policy.reason + " " + NEEDS_MIGRATION);
  } else if (migrated(row)) {
    const recipients = Array.isArray(row.recipients) ? row.recipients : [];
    if (row.kind === "plmateri" && actor === "owner" && !recipients.length) throw fail(400, "Isi daftar akun Google penerima dulu, baru sahkan versi final.");
    const mark = { version: row.version, at: new Date().toISOString(), ...(row.kind === "plmateri" && actor === "owner" ? { recipients } : {}) };
    patch.acc = { ...(row.acc || {}), [actor]: mark };
    if (row.kind === "plmateri") {
      const marks = approvalsOf({ ...row, acc: patch.acc });
      complete = Boolean(marks.owner && marks.piocheck && recipients.length);
    }
  }
  if (complete) patch.status = ACTIONS.approve;
  return { patch, complete, forward: complete && forward && row.kind === "psdraft" };
}

async function decide(body, actor) {
  const row = await findTicket(clean(body.id, 36));
  const note = clean(body.note, 2000);
  const seen = body.version == null || body.version === "" ? null : Number(body.version);
  const staleVersion = migrated(row) && seen !== null && seen !== row.version;

  if (row.status !== "awaiting_acc" || staleVersion) {
    // Dua orang memutuskan versi yang sama dengan cara berbeda: PioBot menahan, Owner melihat keduanya.
    if (migrated(row) && !staleVersion && ["approved", "revision", "rejected"].includes(row.status)) {
      const last = rules.lastDirection(row, await eventsOf(row.id));
      if (last && last.actor !== actor && ["approve", "revise", "reject"].includes(last.action) && last.action !== body.action) {
        const held = await holdForOwner(row, "konflik", [last, { actor, action: body.action, text: note, at: new Date().toISOString() }]);
        return { item: held, message: "Arahanmu bertentangan dengan arahan " + WHO[last.actor] + ". Pengajuan ditahan sampai Owner memutuskan." };
      }
    }
    throw fail(409, staleVersion ? "Draf sudah berganti versi. Muat ulang dan tinjau versi terbaru." : "Pengajuan ini tidak sedang menunggu ACC.");
  }
  if (body.action === "approve" && migrated(row) && row.version > 0 && seen === null) throw fail(400, "Sebutkan versi draf yang di-ACC. Muat ulang halaman.");

  // PioCheck tidak bisa membatalkan versi yang sudah disahkan Owner sendirian: itu arahan bertentangan.
  if (actor === "piocheck" && body.action !== "approve" && migrated(row) && approvalsOf(row).owner) {
    const mine = { actor, action: body.action, text: note, at: new Date().toISOString() };
    const owners = { actor: "owner", action: "approve", text: "Versi " + row.version + " disahkan Owner.", at: approvalsOf(row).owner.at };
    return { item: await holdForOwner(row, "konflik", [owners, mine]), message: "Owner sudah mengesahkan versi ini. Pengajuan ditahan sampai Owner memutuskan." };
  }

  let patch = {}, complete = true, forward = false;
  if (body.action === "approve") {
    ({ patch, complete, forward } = await approve(row, actor, note, body.forward !== false));
  } else if (body.action === "revise") {
    if (!note) throw fail(400, "Tulis catatan revisi agar agen tahu apa yang diubah.");
    if (actor === "piocheck") {
      // Blueprint: setiap usulan perubahan menunggu ACC Owner sebelum agen mengerjakannya.
      if (!migrated(row)) throw fail(503, "Usulan perubahan menunggu ACC Owner. " + NEEDS_MIGRATION);
      const item = await holdForOwner(row, "usulan", [{ actor, action: "revise", text: note, at: new Date().toISOString() }]);
      return { item, message: "Usulan perubahan diteruskan ke Owner. Agen belum mengerjakannya." };
    }
    patch = { status: ACTIONS.revise, revision_note: note, ...(migrated(row) ? { revision_by: actor, acc: {}, hold: null } : {}) };
  } else {
    patch = { status: ACTIONS.reject };
  }

  const updated = await change(row, "status=eq.awaiting_acc", patch);
  await logEvent(updated.id, actor, "acc:" + body.action, note, migrated(row) ? { version: row.version, ...(row.kind === "plmateri" ? { recipients: row.recipients || [] } : {}) } : null);
  let message = "";
  if (body.action === "approve" && !complete) message = actor === "owner" ? "Pengesahan Owner tercatat. Menunggu PioCheck memeriksa isi." : "Isi sudah ditandai diperiksa. Menunggu Owner mengesahkan versi final dan penerima.";
  if (forward) {
    try {
      if (await forwardToMedia(updated)) message = "Di-ACC. PioBot sudah meneruskannya ke PSMedia.";
    } catch (error) {
      console.error("Forward to PSMedia failed", error && error.status || error && error.name || "unknown");
      message = "Di-ACC, tetapi pengajuan PSMedia belum terbuat. Pakai tombol Lanjut ke PSMedia.";
    }
  }
  return { item: updated, message };
}

// Putusan Owner atas tiket yang ditahan (usulan perubahan atau arahan bertentangan).
async function resolveHold(body, actor) {
  if (actor !== "owner") throw fail(403, "Hanya Owner yang memutuskan pengajuan yang ditahan.");
  const row = await findTicket(clean(body.id, 36));
  const hold = row.hold;
  if (row.status !== "ditahan_owner" || !hold || !Array.isArray(hold.items)) throw fail(409, "Pengajuan ini tidak sedang ditahan.");
  const pick = clean(String(body.pick == null ? "" : body.pick), 10);
  const note = clean(body.note, 2000);
  const patch = { hold: null };
  let chosen = "";
  const rework = text => Object.assign(patch, { status: rules.reworkStatus(row), revision_note: text, revision_by: "owner", acc: {}, attempts: 0, claimed_at: null });
  if (pick === "batal") {
    patch.status = rules.restoredStatus(row, hold.from);
    chosen = "Perubahan tidak dipakai; arahan sebelumnya tetap berlaku.";
  } else if (pick === "koreksi") {
    if (!note) throw fail(400, "Tulis koreksimu.");
    rework(note);
    chosen = "Koreksi Owner: " + note;
  } else if (/^\d$/.test(pick) && hold.items[Number(pick)]) {
    const item = hold.items[Number(pick)];
    chosen = "Dipakai arahan " + (WHO[item.actor] || item.actor) + ": " + (item.text || item.action);
    if (item.action === "revise" || item.action === "arahan") rework(note ? item.text + "\n\nTambahan Owner: " + note : item.text);
    else if (item.action === "reject") patch.status = "rejected";
    else if (item.action === "approve") {
      const result = await approve({ ...row, status: "awaiting_acc" }, "owner", note, false);
      Object.assign(patch, result.patch);
      patch.status = result.complete ? "approved" : "awaiting_acc";
    } else patch.status = rules.restoredStatus(row, hold.from);
  } else throw fail(400, "Pilih arahan yang dipakai.");
  const updated = await change(row, "status=eq.ditahan_owner", patch);
  const both = hold.items.map(i => (WHO[i.actor] || i.actor) + " (" + i.action + "): " + (i.text || "-")).join(" | ");
  await logEvent(row.id, actor, "putusan:" + pick, patch.status === "rejected" ? chosen : (pick === "koreksi" ? note : chosen), { version: row.version, directions: both });
  return { item: updated, message: "Putusan tercatat di riwayat." };
}

// Arahan baru di luar tombol ACC. Berbeda orang dengan arahan terakhir = ditahan.
async function direct(body, actor) {
  const row = await findTicket(clean(body.id, 36));
  const note = clean(body.note, 2000);
  if (!note) throw fail(400, "Tulis arahannya.");
  if (!migrated(row)) throw fail(503, NEEDS_MIGRATION);
  if (!["new", "processing", "awaiting_acc", "revision", "approved"].includes(row.status)) throw fail(409, "Pengajuan ini tidak bisa diberi arahan baru pada status sekarang.");
  const last = rules.lastDirection(row, await eventsOf(row.id));
  const mine = { actor, action: "arahan", text: note, at: new Date().toISOString() };
  if (last && last.actor !== actor) {
    return { item: await holdForOwner(row, "konflik", [last, mine]), message: "Arahan ini berbeda dari arahan " + WHO[last.actor] + ". Pengajuan ditahan sampai Owner memutuskan." };
  }
  if (actor === "piocheck") {
    return { item: await holdForOwner(row, "usulan", [mine]), message: "Usulan perubahan diteruskan ke Owner." };
  }
  const updated = await change(row, "status=eq." + row.status, { status: rules.reworkStatus(row), revision_note: note, revision_by: actor, acc: {} });
  await logEvent(row.id, actor, "arahan", note, { version: row.version });
  return { item: updated, message: "Arahan dikirim ke agen." };
}

async function setRecipients(body, actor) {
  const row = await findTicket(clean(body.id, 36));
  if (row.kind !== "plmateri") throw fail(400, "Daftar penerima hanya untuk materi PioLearn.");
  if (!migrated(row)) throw fail(503, NEEDS_MIGRATION);
  if (!["new", "processing", "awaiting_acc", "revision", "approved", "done"].includes(row.status)) throw fail(409, "Daftar penerima tidak bisa diubah pada status sekarang.");
  const parsed = rules.parseRecipients(clean(body.recipients, 20000));
  if (parsed.invalid.length) throw fail(400, "Alamat tidak valid: " + parsed.invalid.slice(0, 3).join(", "));
  if (parsed.tooMany) throw fail(400, "Maksimal 200 penerima per pengajuan.");
  if (parsed.valid.join(",") === (row.recipients || []).join(",")) return { item: row, message: "Daftar penerima tidak berubah." };
  // Penerima berubah: pengesahan Owner gugur, materi yang sudah di-ACC kembali menunggu Owner.
  const acc = { ...(row.acc || {}) };
  delete acc.owner;
  const patch = { recipients: parsed.valid, acc };
  const reopen = ["approved", "done"].includes(row.status) && row.result && row.result.content;
  if (reopen) patch.status = "awaiting_acc";
  const updated = await change(row, "status=eq." + row.status, patch);
  await logEvent(row.id, actor, "penerima", parsed.valid.length + " penerima: " + parsed.valid.join(", "), { version: row.version, recipients: parsed.valid });
  return { item: updated, message: reopen ? "Penerima berubah: materi menunggu pengesahan Owner lagi." : "Daftar penerima disimpan." };
}

async function forward(body) {
  const row = await findTicket(clean(body.id, 36));
  if (row.kind !== "psdraft" || !["approved", "finalizing", "done"].includes(row.status)) throw fail(409, "Hanya brief PSDraft yang sudah di-ACC yang bisa dilanjutkan.");
  if (!await forwardToMedia(row)) throw fail(409, "Pengajuan PSMedia untuk brief ini sudah ada.");
  return { item: row, message: "PioBot meneruskan brief ke PSMedia." };
}

async function create(body, actor) {
  const kind = clean(body.kind, 20);
  const title = clean(body.title, 200);
  const brief = clean(body.brief, 4000);
  if (!KINDS[kind]) throw fail(400, "Jenis tugas tidak dikenal.");
  if (!title) throw fail(400, "Judul tugas wajib diisi.");
  const request = {
    brief,
    channel: clean(body.channel, 60) || "TikTok + YouTube Shorts",
    audience: clean(body.audience, 200),
    deadline: clean(body.deadline, 40)
  };
  if (kind === "pgquo" || kind === "plmateri") delete request.channel;
  let recipients = [];
  if (kind === "plmateri" && body.recipients) {
    const parsed = rules.parseRecipients(clean(body.recipients, 20000));
    if (parsed.invalid.length) throw fail(400, "Alamat penerima tidak valid: " + parsed.invalid.slice(0, 3).join(", "));
    recipients = parsed.valid;
  }
  let rows;
  try {
    rows = await supabaseRequest("piobot_tickets", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ agent: AGENT_OF[kind], kind, title, request, created_by: actor, ...(recipients.length ? { recipients } : {}) })
    });
  } catch (error) {
    if (error && error.status === 400 && (kind === "pgquo" || recipients.length)) throw fail(503, NEEDS_MIGRATION);
    throw error;
  }
  const row = rows && rows[0];
  if (row) await logEvent(row.id, actor, "create", brief);
  return row;
}

async function readComplaints(since) {
  const query = columns => supabaseRequest("piobot_complaints?select=" + columns + "&created_at=gte." + encodeURIComponent(since) + "&order=created_at.desc&limit=1000");
  try { return await query("id,priority,status,created_at") || []; }
  catch (error) {
    if (error && error.status === 404) return [];
    if (error && error.status === 400) return await query("id,status,created_at") || [];
    throw error;
  }
}

// Kegiatan kantor 3D per agen. null = supabase/piobot_kegiatan_agen.sql belum dijalankan.
async function readActivity(since) {
  try {
    return await supabaseRequest("piobot_agent_activity?select=agent,action,peer,title,note,created_at&created_at=gte." + encodeURIComponent(since) + "&order=created_at.asc&limit=5000") || [];
  } catch (error) {
    if (error && [400, 404].includes(error.status)) return null;
    throw error;
  }
}

async function report(session) {
  const classes = pantau.untukLaporan(); // tidak pernah gagal: null bila kelas belum bisa dibaca
  const since = new Date(Date.now() - 8 * 86400000).toISOString();
  const tickets = await supabaseRequest("piobot_tickets?select=id,kind,title,status,created_by,request,created_at,updated_at&order=updated_at.desc&limit=500") || [];
  const events = await supabaseRequest("piobot_ticket_events?select=ticket_id,actor,action,note,created_at&created_at=gte." + encodeURIComponent(since) + "&order=created_at.desc&limit=1000") || [];
  return dailyReport({ tickets, events: events.reverse(), complaints: await readComplaints(since), activity: await readActivity(since), classes: await classes, role: session.role });
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ error: "Method tidak didukung." });
  const session = await requireRole(req, res, ["owner", "staff"]);
  if (!session) return;
  return handle(session, req, res);
};

// Dipakai juga oleh aplikasi Android (api/_lib/app/router.js): aturan ACC yang sama, ditegakkan server.
async function handle(session, req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ error: "Method tidak didukung." });
  const actor = actorOf(session);

  try {
    if (req.method === "GET") {
      const params = new URL(req.url, "https://itpio.id").searchParams;
      if (params.get("report") === "harian") return res.status(200).json(await report(session));
      const status = clean(params.get("status"), 20);
      const filter = STATUSES.has(status) ? "&status=eq." + status : "";
      const rows = await supabaseRequest("piobot_tickets?select=*&order=updated_at.desc&limit=100" + filter) || [];
      const ids = rows.map(r => r.id).filter(id => UUID.test(id));
      const events = ids.length
        ? await supabaseRequest("piobot_ticket_events?select=ticket_id,actor,action,note,created_at,version:data->>version&order=created_at.desc&limit=1000&ticket_id=in.(" + ids.join(",") + ")") || []
        : [];
      const byTicket = new Map();
      for (const e of events.slice().reverse()) byTicket.set(e.ticket_id, [...(byTicket.get(e.ticket_id) || []), e]);
      const followed = new Set(rows.map(r => r.request && r.request.source_ticket).filter(Boolean));
      return res.status(200).json({ kinds: KINDS, me: actor, items: rows.map(r => ticketView(r, byTicket.get(r.id), actor, followed)) });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};

    if (body.action === "create") {
      const row = await create(body, actor);
      return res.status(201).json({ item: row && ticketView(row, [], actor) });
    }

    const handlers = { approve: decide, revise: decide, reject: decide, decide: resolveHold, arahan: direct, recipients: setRecipients, forward };
    if (Object.prototype.hasOwnProperty.call(handlers, body.action)) {
      if (!UUID.test(clean(body.id, 36))) return res.status(400).json({ error: "ID pengajuan tidak valid." });
      const { item, message } = await handlers[body.action](body, actor);
      return res.status(200).json({ item: ticketView(item, [], actor), message });
    }

    return res.status(400).json({ error: "Aksi tidak dikenal." });
  } catch (error) {
    if (error && error.expose) return res.status(error.status).json({ error: error.message });
    console.error("Tickets backend unavailable", error && error.status || error && error.name || "unknown");
    if (error && error.status === 404) return res.status(503).json({ error: "Migrasi supabase/pioassist_phase1.sql belum dijalankan." });
    return res.status(503).json({ error: "Pengajuan belum tersambung ke database server." });
  }
}

module.exports.handle = handle;
module.exports.report = report;
