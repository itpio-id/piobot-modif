const { setAuth } = require("../auth");
const { supabaseRequest } = require("../integrations");

const SERVICES = ["Servis laptop/PC", "Jual beli laptop/HP", "Kelas AI", "Website", "Aplikasi", "Konten digital", "Digital marketing", "Manajemen marketplace", "Pengadaan IT", "IT maintenance", "Domain & email bisnis", "Lainnya"];
const attempts = new Map();
const WINDOW_MS = 60 * 60 * 1000;
const LIMIT = 10;

function limited(req) {
  const forwarded = req.headers["x-forwarded-for"] || req.headers["cf-connecting-ip"] || "unknown";
  const ip = String(Array.isArray(forwarded) ? forwarded[0] : forwarded).split(",")[0].trim().slice(0, 80);
  const now = Date.now();
  const entry = attempts.get(ip);
  if (!entry || now - entry.startedAt >= WINDOW_MS) attempts.set(ip, { startedAt: now, count: 1 });
  else entry.count += 1;
  for (const [key, value] of attempts) if (now - value.startedAt >= WINDOW_MS) attempts.delete(key);
  return (attempts.get(ip)?.count || 0) > LIMIT;
}

function cleanText(value, max) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// Nomor WA Indonesia dinormalkan ke format 62xxxxxxxxx.
function normalizeWhatsapp(value) {
  let digits = String(value || "").replace(/[^0-9+]/g, "").replace(/^\+/, "");
  if (digits.startsWith("0")) digits = "62" + digits.slice(1);
  else if (digits.startsWith("8")) digits = "62" + digits;
  return /^62[0-9]{8,13}$/.test(digits) ? digits : "";
}

function parseGuest(body) {
  const name = cleanText(body?.name, 60);
  const email = cleanText(body?.email, 254).toLowerCase();
  const whatsapp = normalizeWhatsapp(body?.whatsapp);
  const service = SERVICES.includes(body?.service) ? body.service : "";
  const complaint = cleanText(body?.complaint, 2000);
  const source = ["itpio.id", "google"].includes(body?.source) ? body.source : "pioassist";
  if (name.length < 2) return { error: "Isi nama kamu (minimal 2 huruf)." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: "Format email belum benar." };
  if (!whatsapp) return { error: "Nomor WhatsApp belum benar. Contoh: 0812 3456 7890." };
  if (!service) return { error: "Pilih layanan yang ingin kamu tanyakan." };
  if (complaint.length < (source === "itpio.id" ? 1 : 5)) return { error: "Ceritakan singkat keluhan atau kebutuhan kamu." };
  return { lead: { name, email, whatsapp, service, complaint, source } };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.status(200).json({ services: SERVICES });
  if (req.method !== "POST") return res.status(405).json({ error: "Method tidak didukung." });
  if (limited(req)) return res.status(429).json({ error: "Terlalu banyak percobaan. Coba lagi nanti." });
  const { lead, error } = parseGuest(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const rows = await supabaseRequest("piobot_guest_leads", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(lead)
    });
    const id = rows?.[0]?.id;
    if (!id) throw new Error("lead not stored");
    setAuth(res, { role: "guest", lead_id: id, username: lead.name, service: lead.service, complaint: lead.complaint });
    return res.status(200).json({ ok: true, role: "guest" });
  } catch (storeError) {
    console.error("Guest lead store failed", storeError?.status || storeError?.name || "unknown");
    return res.status(503).json({ error: "Data tamu belum bisa disimpan. Coba lagi sebentar." });
  }
};

module.exports.parseGuest = parseGuest;
module.exports.normalizeWhatsapp = normalizeWhatsapp;
module.exports.SERVICES = SERVICES;
