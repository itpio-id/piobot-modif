// Sisi Admin chat keluhan: Owner + PioCheck melihat dan menangani tiket keluhan; Owner mengisi data kebijakan.
//   GET  /api/help/complaints?status=menunggu_admin|bot|selesai|semua
//   POST /api/help/complaints  { id, action: "balas" | "selesai" | "kembalikan", message? }
//   GET  /api/help/policies                      (Owner + PioCheck)
//   POST /api/help/policies  { topic, content }  (Owner: tambah / ubah)
//   POST /api/help/policies  { topic, remove: true } (Owner: hapus)
const { requireRole } = require("../auth");
const { supabaseRequest } = require("../integrations");

const STATUSES = ["menunggu_admin", "bot", "selesai"];

async function complaints(req, res) {
  const session = await requireRole(req, res, ["owner", "staff"]);
  if (!session) return;
  if (req.method === "GET") {
    const wanted = new URL(req.url, "http://localhost").searchParams.get("status") || "menunggu_admin";
    const params = new URLSearchParams({ select: "id,code,name,whatsapp,service,status,escalation_reason,escalated_at,customer_username,created_at,updated_at", order: "updated_at.desc", limit: "50" });
    if (STATUSES.includes(wanted)) params.set("status", "eq." + wanted);
    const rows = await supabaseRequest("piobot_complaints?" + params) || [];
    const ids = rows.map(row => row.id);
    const messages = ids.length
      ? await supabaseRequest("piobot_complaint_messages?" + new URLSearchParams({ complaint_id: "in.(" + ids.join(",") + ")", select: "complaint_id,role,content,created_at", order: "id.asc" })) || []
      : [];
    return res.status(200).json({ complaints: rows.map(row => ({ ...row, messages: messages.filter(m => m.complaint_id === row.id).slice(-30) })) });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method tidak didukung." });
  const body = req.body || {};
  const id = String(body.id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: "Tiket tidak valid." });
  const action = String(body.action || "");
  const by = session.role === "owner" ? "Owner" : "PioCheck " + session.username;
  if (action === "balas") {
    const message = String(body.message || "").trim();
    if (!message || message.length > 2000) return res.status(400).json({ error: "Tulis balasan (maksimal 2000 karakter)." });
    await supabaseRequest("piobot_complaint_messages", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ complaint_id: id, role: "admin", content: message }) });
    await supabaseRequest("piobot_complaints?id=eq." + id, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ updated_at: new Date().toISOString() }) });
    return res.status(200).json({ ok: true });
  }
  const changes = action === "selesai" ? { status: "selesai" }
    : action === "kembalikan" ? { status: "bot", bot_failures: 0 }
      : null;
  if (!changes) return res.status(400).json({ error: "Aksi tidak dikenal." });
  const rows = await supabaseRequest("piobot_complaints?id=eq." + id, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ...changes, updated_at: new Date().toISOString() })
  });
  if (!rows?.length) return res.status(404).json({ error: "Tiket tidak ditemukan." });
  const note = action === "selesai" ? `Tiket ditutup oleh ${by}. Terima kasih sudah menghubungi ITPIO.` : `${by} mengembalikan percakapan ke PioBot.`;
  await supabaseRequest("piobot_complaint_messages", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ complaint_id: id, role: "admin", content: note }) });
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

module.exports = { complaints: wrap(complaints), policies: wrap(policies) };
