// Sisi Admin chat keluhan: Owner + PioCheck melihat dan menangani tiket keluhan; Owner mengisi data kebijakan.
//   GET  /api/help/complaints?status=perlu|menunggu_admin|bot|selesai|semua&priority=urgent|hard|medium|low
//   POST /api/help/complaints  { id, action: "balas" | "selesai" | "kembalikan" | "prioritas", message?, priority? }
//   GET  /api/help/policies                      (Owner + PioCheck)
//   POST /api/help/policies  { topic, content }  (Owner: tambah / ubah)
//   POST /api/help/policies  { topic, remove: true } (Owner: hapus)
// Hak (spec-v2-prioritas-apk.md): Owner semua; PioCheck Hard/Medium/Low. Tiket Urgent hanya Owner, dan ini
// ditegakkan di server (PioCheck tidak menerima dan tidak bisa mengubah tiket Urgent), bukan hanya disembunyikan.
const { requireRole } = require("../auth");
const { supabaseRequest } = require("../integrations");
const rules = require("./rules");

const STATUSES = ["menunggu_admin", "bot", "selesai"];
const COLUMNS = "id,code,name,whatsapp,service,status,escalation_reason,escalated_at,customer_username,created_at,updated_at";
const V2_COLUMNS = ",priority,priority_reason,first_response_at,seen_at,flagged";

function missingColumn(error) {
  return error?.status === 400 && /column/i.test(String(error.message || ""));
}

async function logAction(id, actor, action, detail) {
  await supabaseRequest("piobot_complaint_actions", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ complaint_id: id, actor, action, detail: detail ? String(detail).slice(0, 200) : null }) })
    .catch(error => console.error("Complaint action log failed", error?.status || "unknown"));
}

async function patchComplaint(id, changes) {
  const run = body => supabaseRequest("piobot_complaints?id=eq." + id, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }) });
  try { return await run(changes); } catch (error) {
    if (!missingColumn(error)) throw error;
    return await run(Object.fromEntries(Object.entries(changes).filter(([key]) => !["priority", "priority_reason", "first_response_at", "seen_at", "notified_at", "renotified_at"].includes(key))));
  }
}

async function listComplaints(params) {
  try {
    return await supabaseRequest("piobot_complaints?" + new URLSearchParams({ ...params, select: COLUMNS + V2_COLUMNS })) || [];
  } catch (error) {
    if (!missingColumn(error)) throw error;
    return (await supabaseRequest("piobot_complaints?" + new URLSearchParams({ ...params, select: COLUMNS })) || []).map(row => ({ ...row, priority: row.status === "menunggu_admin" ? "medium" : "low" }));
  }
}

async function complaints(req, res) {
  const session = await requireRole(req, res, ["owner", "staff"]);
  if (!session) return;
  return handleComplaints(session, req, res);
}

// Dipakai juga oleh aplikasi Android (api/_lib/app/router.js) dengan sesi dari token HP.
async function handleComplaints(session, req, res) {
  const owner = session.role === "owner";
  if (req.method === "GET") {
    const query = new URL(req.url, "http://localhost").searchParams;
    const wanted = query.get("status") || "perlu";
    const priority = query.get("priority") || "";
    const params = { order: "updated_at.desc", limit: "100" };
    if (wanted === "perlu") params.status = "in.(bot,menunggu_admin)";
    else if (STATUSES.includes(wanted)) params.status = "eq." + wanted;
    let rows = await listComplaints(params);
    // "Perlu ditangani": dialihkan ke Admin, atau Urgent yang masih digali PioBot.
    if (wanted === "perlu") rows = rows.filter(row => row.status === "menunggu_admin" || row.priority === "urgent");
    if (rules.LEVELS.includes(priority)) rows = rows.filter(row => (row.priority || "low") === priority);
    if (!owner) rows = rows.filter(row => row.priority !== "urgent");
    const rank = { urgent: 0, hard: 1, medium: 2, low: 3 };
    if (wanted === "perlu") rows.sort((a, b) => (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3) || String(b.updated_at).localeCompare(String(a.updated_at)));
    rows = rows.slice(0, 50);
    const ids = rows.map(row => row.id);
    const messages = ids.length
      ? await supabaseRequest("piobot_complaint_messages?" + new URLSearchParams({ complaint_id: "in.(" + ids.join(",") + ")", select: "complaint_id,role,content,created_at", order: "id.asc" })) || []
      : [];
    // Owner membuka daftar = tiket Urgent dianggap sudah dilihat (pengingat ulang 30 menit tidak dikirim).
    const unseen = owner ? rows.filter(row => row.priority === "urgent" && !row.seen_at).map(row => row.id) : [];
    if (unseen.length) {
      await supabaseRequest("piobot_complaints?id=in.(" + unseen.join(",") + ")", { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ seen_at: new Date().toISOString() }) }).catch(() => {});
    }
    return res.status(200).json({ complaints: rows.map(row => ({ ...row, messages: messages.filter(m => m.complaint_id === row.id).slice(-30) })) });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method tidak didukung." });
  const body = req.body || {};
  const id = String(body.id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: "Tiket tidak valid." });
  const action = String(body.action || "");
  const by = (owner ? "Owner" : "PioCheck " + session.username) + (session.device ? " · HP " + session.device.name : "");
  const found = (await listComplaints({ id: "eq." + id, limit: "1" }))[0];
  if (!found) return res.status(404).json({ error: "Tiket tidak ditemukan." });
  if (!owner && found.priority === "urgent") return res.status(403).json({ error: "Tiket Urgent hanya bisa ditangani Owner." });
  if (action === "balas") {
    const message = String(body.message || "").trim();
    if (!message || message.length > 2000) return res.status(400).json({ error: "Tulis balasan (maksimal 2000 karakter)." });
    await supabaseRequest("piobot_complaint_messages", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ complaint_id: id, role: "admin", content: message }) });
    await patchComplaint(id, found.first_response_at ? {} : { first_response_at: new Date().toISOString() });
    await logAction(id, by, "balas", null);
    return res.status(200).json({ ok: true });
  }
  if (action === "prioritas") {
    const level = String(body.priority || "");
    if (!rules.LEVELS.includes(level)) return res.status(400).json({ error: "Prioritas harus urgent, hard, medium, atau low." });
    if (level === found.priority) return res.status(200).json({ ok: true, priority: level });
    // Diubah manusia: boleh naik atau turun. Naik = dikabarkan ulang sesuai tingkat barunya.
    const up = rules.raise(found.priority || "low", level) === level;
    const rows = await patchComplaint(id, { priority: level, priority_reason: `diubah ${by}`, ...(up ? { notified_at: null, renotified_at: null } : {}) });
    if (!rows?.length) return res.status(404).json({ error: "Tiket tidak ditemukan." });
    await logAction(id, by, "prioritas", `${found.priority || "low"} -> ${level}`);
    return res.status(200).json({ ok: true, priority: level });
  }
  const changes = action === "selesai" ? { status: "selesai" }
    : action === "kembalikan" ? { status: "bot", bot_failures: 0 }
      : null;
  if (!changes) return res.status(400).json({ error: "Aksi tidak dikenal." });
  const rows = await patchComplaint(id, changes);
  if (!rows?.length) return res.status(404).json({ error: "Tiket tidak ditemukan." });
  const note = action === "selesai" ? `Tiket ditutup oleh ${by}. Terima kasih sudah menghubungi ITPIO.` : `${by} mengembalikan percakapan ke PioBot.`;
  await supabaseRequest("piobot_complaint_messages", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ complaint_id: id, role: "admin", content: note }) });
  await logAction(id, by, action, null);
  return res.status(200).json({ ok: true, status: rows[0].status });
}

async function policies(req, res) {
  const session = await requireRole(req, res, req.method === "GET" ? ["owner", "staff"] : ["owner"]);
  if (!session) return;
  if (req.method === "GET") {
    return res.status(200).json({ policies: await supabaseRequest("piobot_policies?select=topic,content,valid_from,updated_by,updated_at&order=topic.asc") || [] });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method tidak didukung." });
  const body = req.body || {};
  const topic = String(body.topic || "").trim().replace(/\s+/g, " ");
  if (topic.length < 2 || topic.length > 60) return res.status(400).json({ error: "Topik 2 sampai 60 karakter." });
  if (body.remove === true) {
    await supabaseRequest("piobot_policies?topic=eq." + encodeURIComponent(topic), { method: "DELETE", headers: { Prefer: "return=minimal" } });
    return res.status(200).json({ ok: true });
  }
  const content = String(body.content || "").trim();
  if (!content || content.length > 4000) return res.status(400).json({ error: "Isi kebijakan 1 sampai 4000 karakter." });
  await supabaseRequest("piobot_policies?on_conflict=topic", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ topic, content, valid_from: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10), updated_by: session.email || "owner", updated_at: new Date().toISOString() })
  });
  return res.status(200).json({ ok: true });
}

function wrap(fn) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try { return await fn(req, res); } catch (error) {
      console.error("Help admin failed", error?.status || error?.name || "unknown");
      return res.status(503).json({ error: "Data keluhan belum dapat dibuka. Coba lagi sebentar." });
    }
  };
}

module.exports = { complaints: wrap(complaints), policies: wrap(policies), handleComplaints: (session, req, res) => wrap((rq, rs) => handleComplaints(session, rq, rs))(req, res) };
