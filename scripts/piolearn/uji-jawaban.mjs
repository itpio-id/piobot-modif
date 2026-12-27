// PioLearn: jalankan soal uji lewat otak asli (memanggil model, memakai kredit) dan simpan jawabannya untuk dinilai manusia.
//
//   node --env-file=<berkas env> scripts/piolearn/uji-jawaban.mjs <folder data PioLearn> [nomor soal, mis. 3,17]
//
// Soal: <folder>/uji/soal.json (atau SOAL=nama). Hasil: <folder>/uji/<nama>-hasil.md. Bank dan info yang dipakai adalah yang disetujui Owner (keputusan.json), sama dengan yang terpasang.
// Tiap soal boleh memuat `riwayat` (percakapan sebelumnya) dan `bagian` (bab yang sedang dibuka).
import fs from "node:fs";
import path from "node:path";
import engine from "../../api/_lib/learn/engine.js";
import help from "../../api/_lib/help/chat.js";
import { disetujui } from "./buat-sql.mjs";

const [dasar, pilih] = process.argv.slice(2);
if (!dasar) { console.error("Isi folder data PioLearn."); process.exit(1); }
const baca = nama => JSON.parse(fs.readFileSync(path.join(dasar, nama), "utf8"));
const { keputusan, info = {} } = baca("keputusan.json");
const otak = Object.fromEntries([["trk-00", "ai-dari-nol"], ["creative-ai", "ai-konten"]].map(([kelas, nama]) =>
  [kelas, engine.siapkan({ kelas, materi: baca(`materi/${nama}.json`), bank: disetujui(baca(`bank/${nama}.json`), keputusan), info })]));

const nama = process.env.SOAL || "soal";
const nomor = pilih && new Set(pilih.split(",").map(Number));
const antre = baca(`uji/${nama}.json`).map((s, i) => ({ ...s, no: i + 1 })).filter(s => !nomor || nomor.has(s.no)), hasil = [];
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let s; (s = antre.shift());) {
    let modelDipakai = false, mentah = "";
    const mulai = Date.now();
    const h = await engine.jawab(otak[s.kelas], s.t, { riwayat: s.riwayat, topik: s.bagian, tanyaModel: async (...a) => { modelDipakai = true; return mentah = await help.askModel(...a); } });
    hasil.push({ ...s, h, modelDipakai, mentah, detik: (Date.now() - mulai) / 1000 });
  }
}));
hasil.sort((a, b) => a.no - b.no);
const salah = hasil.filter(r => !r.harap.includes(r.h.jenis));
fs.writeFileSync(path.join(dasar, `uji/${nama}-hasil.md`), hasil.map(r => [
  `## ${r.no}. ${r.t}`, `jenis: ${r.h.jenis} (harap ${r.harap.join("/")})${r.h.mendesak ? ", mendesak" : ""}${r.modelDipakai ? `, ${r.detik.toFixed(1)} dtk` : ", tanpa model"}${r.h.alasan ? `, alasan: ${r.h.alasan}` : ""}`,
  `harus memuat: ${r.kunci}`, `rujukan: ${r.h.rujukan.map(x => x.id).join(", ") || "-"}`, "", r.h.teks, ...(r.h.jenis === "alih" && r.mentah ? ["", `(mentah: ${r.mentah.replace(/\s+/g, " ").slice(0, 500)})`] : [])].join("\n")).join("\n\n") + "\n");
console.log(`${hasil.length} soal, jenis sesuai ${hasil.length - salah.length}, memanggil model ${hasil.filter(r => r.modelDipakai).length} kali`);
for (const r of salah) console.log(`  - ${r.no}: ${r.h.jenis}, harap ${r.harap.join("/")}. ${r.h.alasan}`);
