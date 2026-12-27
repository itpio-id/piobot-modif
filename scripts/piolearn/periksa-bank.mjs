// PioLearn: periksa bank tanya-jawab terhadap potongan materi (hasil ambil-materi.mjs).
//
//   node scripts/piolearn/periksa-bank.mjs <folder data PioLearn, mis. .scratch/piolearn-lms>
//
// Yang diperiksa: jumlah, ID ganda, rujukan ada di materi, panjang, kata terlarang, dan setiap angka
// di jawaban harus muncul di bab yang dirujuk. Kecocokan makna tetap perlu dibaca manusia.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import rules from "../../api/_lib/learn/rules.js";

const { angka } = rules;
const LARANGAN = [
  [/[—–]/, "tanda pisah panjang"],
  [/surabaya|sidoarjo/i, "nama kota yang tidak boleh disebut"],
  [/\brp\s?\d|\d+\s?(ribu|juta)\b|rupiah/i, "nominal harga"],
  [/https?:\/\/|wa\.me|\b08\d{8,}/i, "tautan atau nomor kontak"],
  [/\b(refund|pengembalian dana|sertifikat|masa aktif)\b/i, "topik info tetap (harus dari isian Owner)"],
];

/** Daftar masalah satu kelas; kosong berarti lolos. */
export function periksaBank(bank, materi, jumlah = 30) {
  const masalah = [], peta = new Map(materi.map(p => [p.id, p])), id = new Set(), tanya = new Set();
  if (bank.length !== jumlah) masalah.push(`Jumlah ${bank.length}, seharusnya ${jumlah}.`);
  for (const b of bank) {
    const catat = pesan => masalah.push(`${b.id}: ${pesan}`);
    if (id.has(b.id)) catat("ID ganda");
    id.add(b.id);
    for (const t of [b.tanya, ...b.variasi]) {
      const kunci = t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (tanya.has(kunci)) catat(`pertanyaan ganda "${t}"`);
      tanya.add(kunci);
    }
    if (b.jawab.length < 60 || b.jawab.length > 600) catat(`panjang jawaban ${b.jawab.length} karakter`);
    for (const [pola, nama] of LARANGAN) if (pola.test([b.tanya, ...b.variasi, b.jawab].join("\n"))) catat(nama);
    if (!b.rujukan.length) catat("tanpa rujukan");
    const hilang = b.rujukan.filter(r => !peta.has(r));
    if (hilang.length) catat(`rujukan tidak ada: ${hilang.join(", ")}`);
    const sumber = angka(b.rujukan.map(r => peta.get(r)).filter(Boolean).map(p => `${p.sumber}\n${p.judul}\n${p.teks}`).join("\n"));
    const liar = [...angka(b.jawab)].filter(n => n !== "1" && !sumber.has(n));
    if (liar.length) catat(`angka tidak ada di bab rujukan: ${liar.join(", ")}`);
  }
  return masalah;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dasar = process.argv[2];
  if (!dasar) { console.error("Isi folder data PioLearn."); process.exit(1); }
  const baca = (jenis, nama) => JSON.parse(fs.readFileSync(path.join(dasar, jenis, `${nama}.json`), "utf8"));
  let gagal = 0;
  for (const nama of ["ai-dari-nol", "ai-konten"]) {
    const masalah = periksaBank(baca("bank", nama), baca("materi", nama));
    gagal += masalah.length;
    console.log(`${nama}: ${masalah.length ? `${masalah.length} masalah` : "lolos"}`);
    for (const m of masalah) console.log("  -", m);
  }
  process.exit(gagal ? 1 : 0);
}
