// Jembatan PioLearn ke data. Pengetahuan (materi, bank jawaban, info tetap) ada di Supabase PioBot dan hanya bisa
// dibaca server. Pertanyaan member ada di Supabase itpio.id; PioBot hanya menyentuhnya lewat fungsi piolearn_*
// berkunci (supabase/piolearn-chat.sql di repo itpioid), tidak memegang kunci penuh database itu.
const integrations = require("../integrations");
const engine = require("./engine");

const SIMPAN_MS = 5 * 60_000;
const ingatan = new Map(); // kelas → { sampai, p }

function config() {
  return {
    url: String(process.env.ITPIO_SUPABASE_URL || "").trim().replace(/\/+$/, ""),
    key: String(process.env.ITPIO_SUPABASE_PUBLISHABLE_KEY || "").trim(),
    kunci: String(process.env.PIOLEARN_DB_KEY || "").trim()
  };
}

const siap = () => { const c = config(); return Boolean(/^https?:\/\//.test(c.url) && c.key && c.kunci); };

async function itpio(path, { token = "", body } = {}) {
  const cfg = config();
  const response = await fetch(cfg.url + "/rest/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: { apikey: cfg.key, "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000)
  });
  const teks = await response.text();
  if (!response.ok) throw Object.assign(new Error("Database itpio.id menolak permintaan."), { status: response.status });
  return teks ? JSON.parse(teks) : null;
}

const fungsi = (nama, isi) => itpio("rpc/" + nama, { body: { p_kunci: config().kunci, ...isi } });

/** Benar bila token login itu memang pemilik pertanyaan (diputuskan RLS itpio.id, bukan oleh kiriman browser). */
async function milik(token, id) {
  const baris = await itpio("class_questions?select=id&id=eq." + id, { token });
  return Array.isArray(baris) && baris.length === 1;
}

/** Pengetahuan satu kelas, siap dipakai mesin jawab. Disimpan 5 menit di memori. */
async function pengetahuan(kelas) {
  const ada = ingatan.get(kelas);
  if (ada && ada.sampai > Date.now()) return ada.p;
  const baris = await integrations.supabaseRequest("piobot_learn?select=jenis,kunci,isi&order=urut.asc,kunci.asc&kelas=eq." + kelas) || [];
  const isi = jenis => baris.filter(b => b.jenis === jenis);
  const materi = isi("materi").map(b => ({ ...b.isi, id: b.kunci, kelas }));
  if (!materi.length) throw new Error("Materi kelas belum diunggah: " + kelas);
  const p = engine.siapkan({ kelas, materi, bank: isi("bank").map(b => ({ ...b.isi, id: b.kunci })), info: Object.fromEntries(isi("info").map(b => [b.kunci, b.isi.nilai])) });
  ingatan.set(kelas, { sampai: Date.now() + SIMPAN_MS, p });
  return p;
}

/** Jawab satu pertanyaan yang sudah tersimpan. null = sudah dijawab, sedang dikerjakan, atau model gagal (dicoba lagi oleh antrean). */
async function proses(id, opsi = {}) {
  const q = await fungsi("piolearn_ambil", { p_id: id });
  if (!q) return null;
  const p = await pengetahuan(q.kelas);
  const h = await engine.jawab(p, q.tanya, { riwayat: q.riwayat || [], topik: q.topik || "", ...opsi });
  if (h.ulang) return null;
  const hasil = { jenis: h.jenis, teks: h.teks, rujukan: h.rujukan, alih: h.alih, mendesak: h.mendesak, alasan: h.alasan };
  return await fungsi("piolearn_simpan", { p_id: id, p_hasil: hasil }) ? hasil : null;
}

/** Pertanyaan yang belum sempat dijawab, misalnya karena server mati atau model gagal. */
async function antrean(batas = 5) {
  const daftar = await fungsi("piolearn_antrean", { p_batas: batas }) || [];
  let selesai = 0;
  for (const id of daftar) {
    try { if (await proses(id)) selesai += 1; }
    catch (error) { console.error("PioLearn retry failed", error && (error.status || error.name) || "unknown"); }
  }
  return { ditemukan: daftar.length, selesai };
}

// ---- Sisi pengajar (tab Kelas di aplikasi Android) ----
const pengajar = {
  daftar: async (status, { id = null, batas = 50 } = {}) => await fungsi("piolearn_pengajar_daftar", { p_status: status, p_id: id, p_batas: batas }) || [],
  jawab: (id, jawaban, oleh, lama) => fungsi("piolearn_pengajar_jawab", { p_id: id, p_jawaban: jawaban, p_oleh: oleh, p_lama: lama }),
  draf: (id, draf) => fungsi("piolearn_pengajar_draf", { p_id: id, p_draf: draf }),
  dikabari: id => fungsi("piolearn_pengajar_dikabari", { p_id: id })
};

// Jawaban pengajar yang diusulkan jadi pengetahuan. Mesin jawab hanya membaca jenis "bank", jadi usulan
// tidak pernah dipakai sebelum Owner menyetujuinya.
const AWALAN = "pengajar-";
const tempat = (jenis, kelas, id) => "piobot_learn?jenis=eq." + jenis + "&kelas=eq." + encodeURIComponent(kelas) + "&kunci=eq." + AWALAN + id;
const tulis = (jenis, kelas, id, isi) => integrations.supabaseRequest("piobot_learn?on_conflict=kelas,jenis,kunci", {
  method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
  body: JSON.stringify({ kelas, jenis, kunci: AWALAN + id, isi, urut: 1000, updated_at: new Date().toISOString() })
});
const usulan = {
  daftar: async () => (await integrations.supabaseRequest("piobot_learn?select=kelas,kunci,isi,updated_at&jenis=eq.usulan&order=updated_at.asc&limit=100") || [])
    .map(b => ({ id: b.kunci.slice(AWALAN.length), kelas: b.kelas, tanya: b.isi.tanya, jawab: b.isi.jawab, oleh: b.isi.oleh || "", dibuat: b.updated_at })),
  buat: (kelas, id, isi) => tulis("usulan", kelas, id, isi),
  hapus: (kelas, id) => integrations.supabaseRequest(tempat("usulan", kelas, id), { method: "DELETE", headers: { Prefer: "return=minimal" } }),
  setujui: async (kelas, id, isi) => { await tulis("bank", kelas, id, isi); await usulan.hapus(kelas, id); ingatan.delete(kelas); }
};

module.exports = { siap, milik, proses, antrean, pengetahuan, pengajar, usulan, lupakan: () => ingatan.clear() };
