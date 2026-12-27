// PioLearn: ubah materi kelas itpio.id menjadi potongan pengetahuan (satu sumber, tidak ditulis ulang).
//
//   node scripts/piolearn/ambil-materi.mjs --itpioid <folder repo itpioid> --naskah <folder naskah AI dari Nol> --out <folder>
//
// PENTING: repo ini PUBLIK, sedangkan materi kelas berbayar. Hasil hanya boleh ditulis ke folder .scratch/
// (diabaikan git) atau ke luar repo; script menolak tujuan lain.
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** true bila folder tujuan aman untuk materi privat: di luar repo, atau di dalam .scratch/. */
export function tujuanAman(out, repo = REPO) {
  const rel = path.relative(repo, path.resolve(out));
  if (rel.startsWith("..") || path.isAbsolute(rel)) return true;
  return rel.split(path.sep)[0] === ".scratch";
}

/** Naskah VO: tiap "[Slide N — Judul]" menjadi satu potongan. */
export function potongNaskah(teks, nomor, judulVideo) {
  const hasil = [];
  for (const blok of String(teks).replace(/^\uFEFF/, "").split(/^(?=\[Slide \d+)/m)) {
    const kepala = blok.match(/^\[Slide (\d+)\s*[—–-]\s*(.+?)\]\s*\r?\n([\s\S]*)$/);
    if (!kepala) continue;
    // Nama kota di contoh naskah tidak boleh ikut ke jawaban PioLearn.
    const isi = kepala[3].replace(/\s*\r?\n\s*/g, " ").replace(/\b(Surabaya|Sidoarjo)\b/gi, "luar kota").trim();
    if (!isi) continue;
    hasil.push({
      id: `nol-v${nomor}-s${kepala[1].padStart(2, "0")}`,
      kelas: "trk-00",
      sumber: `Video ${nomor} · ${judulVideo}`,
      judul: kepala[2].trim(),
      url: "/member/AIDariNol",
      teks: isi,
    });
  }
  return hasil;
}

/** Isi Class AITpio (content.ts): bab video, prompting, pemecahan masalah, FAQ, tips, tool, glosarium. */
export function potongKonten(c) {
  const kelas = "creative-ai", dasar = "/member/AIClass", out = [];
  const tambah = (id, sumber, judul, jalur, teks) => out.push({ id, kelas, sumber, judul, url: `${dasar}/${jalur}`, teks });
  for (const m of c.MODULES) for (const b of m.chapters) {
    tambah(b.id, `Video ${m.number} · ${m.title}`, b.title, `bab/${m.slug}/${b.number}`, [b.summary, ...b.corePoints].join("\n"));
  }
  for (const level of c.PROMPT_LEVELS) for (const p of level.chapters) {
    tambah(p.id, `Belajar Prompting · ${level.name}`, p.title, "prompting", [p.summary, `Contoh kurang baik: ${p.badExample}`, `Contoh baik: ${p.goodExample}`,
      `Template: ${p.template}`, `Latihan: ${p.exercise}`, `Checklist: ${p.checklist.join(" ")}`].join("\n"));
  }
  c.HELP_ITEMS.forEach((h, i) => tambah(`bantuan-${i + 1}`, "Pusat Bantuan", h.symptom, "bantuan", `Penyebab: ${h.cause}\nSolusi: ${h.solution}`));
  c.FAQS.forEach(([q, a], i) => tambah(`faq-${i + 1}`, "FAQ kelas", q, "faq", a));
  c.TIPS.forEach((t, i) => tambah(`tips-${i + 1}`, `Tips · ${t.category}`, t.title, "tips", t.text));
  c.TOOLS.forEach(t => tambah(`tool-${t.id}`, `Tools AI · ${t.category}`, t.name, `tool/${t.id}`, [t.summary, `Kemampuan: ${t.capabilities.join("; ")}`, `Langkah: ${t.steps.join("; ")}`].join("\n")));
  tambah("glosarium", "Glosarium", "Istilah kelas", "glosarium", c.GLOSSARY.map(([k, v]) => `${k}: ${v}`).join("\n"));
  return out;
}

// Berkas .ts di itpioid saling mengimpor tanpa akhiran; Node butuh alamat lengkapnya.
async function muatTs(berkas) {
  const kait = registerHooks({
    resolve(spec, ctx, next) {
      if (spec.startsWith(".") && ctx.parentURL?.endsWith(".ts") && !path.extname(spec)) return next(spec + ".ts", ctx);
      return next(spec, ctx);
    },
  });
  try { return await import(pathToFileURL(berkas).href); } finally { kait.deregister(); }
}

async function utama(argv) {
  const opsi = Object.fromEntries(argv.map((a, i) => a.startsWith("--") ? [a.slice(2), argv[i + 1]] : null).filter(Boolean));
  for (const wajib of ["itpioid", "naskah", "out"]) if (!opsi[wajib]) throw new Error(`Isi --${wajib}.`);
  if (!tujuanAman(opsi.out)) throw new Error("Tujuan ada di dalam repo publik. Pakai folder .scratch/ atau folder di luar repo.");

  const { videos } = JSON.parse(fs.readFileSync(path.join(opsi.itpioid, "public/kelas-ai-dari-nol/videos.json"), "utf8"));
  const nol = videos.flatMap(v => {
    const berkas = path.join(opsi.naskah, `naskah-vo-video-${String(v.n).padStart(2, "0")}.txt`);
    const potongan = potongNaskah(fs.readFileSync(berkas, "utf8"), v.n, v.title);
    if (!potongan.length) throw new Error(`Naskah video ${v.n} tidak terbaca: ${berkas}`);
    return potongan;
  });
  const konten = potongKonten(await muatTs(path.resolve(opsi.itpioid, "src/ruangkerja/data/content.ts")));

  const folder = path.join(opsi.out, "materi");
  fs.mkdirSync(folder, { recursive: true });
  for (const [nama, isi] of [["ai-dari-nol", nol], ["ai-konten", konten]]) {
    const ganda = isi.map(p => p.id).filter((id, i, semua) => semua.indexOf(id) !== i);
    if (ganda.length) throw new Error(`ID ganda di ${nama}: ${ganda.join(", ")}`);
    fs.writeFileSync(path.join(folder, `${nama}.json`), JSON.stringify(isi, null, 1) + "\n");
    console.log(`${nama}: ${isi.length} potongan, ${isi.reduce((n, p) => n + p.teks.split(/\s+/).length, 0)} kata`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  utama(process.argv.slice(2)).catch(error => { console.error("GAGAL:", error.message); process.exit(1); });
}
