// PioLearn: susun pengetahuan yang DISETUJUI Owner menjadi satu berkas SQL untuk Supabase PioBot.
//
//   node scripts/piolearn/buat-sql.mjs <folder data PioLearn>
//
// Membaca materi/, bank/, dan keputusan.json (salinan keputusan halaman periksa: { keputusan: { id: { status, tanya?, jawab? } }, info: { kunci: nilai } }).
// Menulis <folder>/piobot_learn_isi.sql. Berkas ini memuat materi berbayar: jangan masuk git.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { tujuanAman } from "./ambil-materi.mjs";
import { periksaBank } from "./periksa-bank.mjs";

export const KELAS = { "trk-00": "ai-dari-nol", "creative-ai": "ai-konten" };
// Isian formulir yang bukan info untuk member.
const BUKAN_INFO = new Set(["video6"]);

/** Hanya "setuju" dan "ubah" yang ikut; perubahan Owner menggantikan draf. */
export function disetujui(bank, keputusan) {
  return bank.flatMap(b => {
    const k = keputusan[b.id];
    if (!k || !["setuju", "ubah"].includes(k.status)) return [];
    return [{ ...b, tanya: k.tanya || b.tanya, jawab: k.jawab || b.jawab }];
  });
}

const kutip = teks => "'" + String(teks).replace(/'/g, "''") + "'";

export function susunSql(baris) {
  const kelas = [...new Set(baris.map(b => b.kelas))];
  const nilai = baris.map((b, i) => `(${kutip(b.kelas)}, ${kutip(b.jenis)}, ${kutip(b.kunci)}, ${kutip(JSON.stringify(b.isi))}::jsonb, ${i})`);
  return ["-- Dibuat scripts/piolearn/buat-sql.mjs. Jalankan di Supabase PioBot setelah supabase/piobot_learn.sql.", "begin;",
    // Jawaban pengajar yang disetujui lewat aplikasi (kunci "pengajar-...") tidak ikut terhapus.
    `delete from public.piobot_learn where kelas in (${kelas.map(kutip).join(", ")}) and kunci not like 'pengajar-%';`,
    "insert into public.piobot_learn (kelas, jenis, kunci, isi, urut) values", nilai.join(",\n") + ";", "commit;", ""].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dasar = process.argv[2];
  if (!dasar) { console.error("Isi folder data PioLearn."); process.exit(1); }
  if (!tujuanAman(path.resolve(dasar))) { console.error("Folder itu bisa masuk repo publik. Pakai folder di .scratch/."); process.exit(1); }
  const baca = nama => JSON.parse(fs.readFileSync(path.join(dasar, nama), "utf8"));
  const { keputusan, info = {} } = baca("keputusan.json"), baris = [];
  for (const [kelas, nama] of Object.entries(KELAS)) {
    const materi = baca(`materi/${nama}.json`), bank = disetujui(baca(`bank/${nama}.json`), keputusan);
    const salah = periksaBank(bank, materi, bank.length);
    if (salah.length) { console.error(`${nama}: ${salah.join("\n  ")}`); process.exit(1); }
    for (const { id, kelas: _, ...isi } of materi) baris.push({ kelas, jenis: "materi", kunci: id, isi });
    for (const { id, ...isi } of bank) baris.push({ kelas, jenis: "bank", kunci: id, isi });
    const terisi = Object.entries(info).filter(([k, v]) => !BUKAN_INFO.has(k) && String(v || "").trim());
    for (const [kunci, v] of terisi) baris.push({ kelas, jenis: "info", kunci, isi: { nilai: String(v).trim() } });
    console.log(`${nama}: ${materi.length} bab, ${bank.length} jawaban disetujui, ${terisi.length} info tetap`);
  }
  fs.writeFileSync(path.join(dasar, "piobot_learn_isi.sql"), susunSql(baris));
}
