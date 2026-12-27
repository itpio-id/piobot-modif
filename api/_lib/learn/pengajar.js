// Sisi pengajar PioLearn: tab "Kelas" di aplikasi Android PioBot dan notifikasinya.
// Pertanyaan yang tidak terjawab PioLearn dikabarkan ke HP Owner dan PioCheck, 08.00 sampai 21.00 WIB;
// refund dan akses bermasalah kapan saja. Draf jawaban selalu diperiksa manusia sebelum sampai ke member.
// Kabar selalu atas nama PioBot: PioLearn melapor ke PioBot, dan PioBot yang bertanya ke Owner/PioCheck.
// Nama dan email member tidak pernah ada di sini (lihat supabase/piolearn-chat.sql di repo itpioid).
const store = require("./store");
const engine = require("./engine");
const rules = require("./rules");
const fcm = require("../app/fcm");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS = ["perlu", "piolearn", "selesai", "usulan"];
const NAMA = { "meta-ads": "Meta Ads", "jualan-produk-digital": "Produk Digital", "trk-09": "AI Agent", ...Object.fromEntries(Object.entries(engine.KELAS).map(([k, v]) => [k, v.nama])) };
const DRAF_NOTIF = 1000; // draf lebih panjang tidak muat di notifikasi: harus dibaca di aplikasi
const SATUAN = 3; // lebih dari ini sekaligus (mis. pukul 08.00) diringkas jadi satu notifikasi

const namaKelas = kelas => NAMA[kelas] || kelas;
const gagal = (status, pesan) => Object.assign(new Error(pesan), { expose: true, status });
const jamWib = now => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", hourCycle: "h23" }).format(now));
/** Hanya kelas PioLearn, dan bukan topik info tetap (itu diisi Owner lewat info tetap, bukan bank jawaban). */
const bisaDisimpan = q => Boolean(engine.KELAS[q.kelas]) && !rules.topikInfo(q.tanya);

/** Buat dan simpan draf untuk satu pertanyaan. "" bila tidak layak dibuatkan draf. */
async function buatDraf(q) {
  if (!bisaDisimpan(q)) return "";
  const p = await store.pengetahuan(q.kelas);
  const draf = await engine.draf(p, q.tanya, {
    topik: q.topik, lama: q.jenis === "alih" ? "" : q.piolearn,
    riwayat: (q.riwayat || []).flatMap(r => [{ dari: "member", teks: r.tanya }, ...(r.jawab ? [{ dari: "piolearn", teks: r.jawab }] : [])])
  });
  await store.pengajar.draf(q.id, draf);
  return draf;
}

function pesan(q, draf) {
  const muat = draf && draf.length <= DRAF_NOTIF;
  return {
    key: "kelas:" + q.id, kind: "kelas", priority: q.mendesak ? "hard" : "task", ref: q.id, tag: "kelas-" + q.id,
    title: `PioBot · ${q.mendesak ? "Mendesak, " : ""}kelas ${namaKelas(q.kelas)} butuh jawabanmu`,
    body: rules.saring(q.tanya).replace(/\s+/g, " ").trim().slice(0, 300) + (q.diminta ? "\nMember meminta jawaban pengajar." : "") + (draf && !muat ? "\nDraf jawaban siap diperiksa di aplikasi." : ""),
    summary: muat ? draf : ""
  };
}

let sibuk = false;
/** Kabarkan pertanyaan baru yang menunggu pengajar. Aman dipanggil berkali-kali; tiap pertanyaan dikabarkan sekali. */
async function kabari({ now = new Date(), devices } = {}) {
  if (sibuk || !store.siap() || !fcm.configured()) return 0;
  sibuk = true;
  try {
    const hp = devices || await fcm.activeDevices(now);
    if (!hp.length) return 0;
    const siang = jamWib(now) >= 8 && jamWib(now) < 21;
    const baris = (await store.pengajar.daftar("kabar", { batas: 30 })).filter(q => q.mendesak || siang);
    const biasa = baris.filter(q => !q.mendesak), ringkas = biasa.length > SATUAN;
    let terkirim = 0;
    for (const q of baris) {
      let draf = q.draf;
      if (!draf && !q.draf_coba) {
        try { draf = await buatDraf(q); }
        catch (error) { console.error("PioLearn draft failed", error && (error.status || error.name) || "unknown"); }
      }
      if (ringkas && !q.mendesak) continue;
      terkirim += await fcm.deliver(pesan(q, draf), { devices: hp, now });
      await store.pengajar.dikabari([q.id]);
    }
    if (ringkas) {
      terkirim += await fcm.deliver({
        key: "kelas-ringkas:" + biasa[0].id + ":" + biasa.length, kind: "kelas", priority: "task", ref: "", tag: "kelas-ringkas",
        title: `PioBot · ${biasa.length} pertanyaan kelas butuh jawabanmu`, body: [...new Set(biasa.map(q => namaKelas(q.kelas)))].join(", ") + "\nBuka tab Kelas untuk menjawab."
      }, { devices: hp, now });
      await store.pengajar.dikabari(biasa.map(q => q.id));
    }
    return terkirim;
  } finally { sibuk = false; }
}

/** GET /api/app/kelas?status=perlu|piolearn|selesai|usulan&id= */
async function daftar(session, { status = "perlu", id = "" } = {}) {
  if (!store.siap()) throw gagal(503, "PioLearn belum disetel di server.");
  if (!STATUS.includes(status)) throw gagal(400, "Status tidak dikenal.");
  if (id && !UUID.test(id)) throw gagal(400, "Pertanyaan tidak valid.");
  const owner = session.role === "owner";
  if (status === "usulan" && !owner) throw gagal(403, "Hanya Owner yang memeriksa usulan jawaban.");
  const usulan = owner ? await store.usulan.daftar() : [];
  if (status === "usulan") return { items: usulan.map(u => ({ ...u, nama_kelas: namaKelas(u.kelas) })), usulan: usulan.length };
  const items = await store.pengajar.daftar(status, id ? { id } : {});
  return { items: items.map(({ draf_coba: _, ...q }) => ({ ...q, nama_kelas: namaKelas(q.kelas), bisa_disimpan: bisaDisimpan(q) })), usulan: usulan.length };
}

/** POST /api/app/kelas { action, id, ... } */
async function aksi(session, body) {
  if (!store.siap()) throw gagal(503, "PioLearn belum disetel di server.");
  const id = String(body.id || ""), owner = session.role === "owner", oleh = owner ? "Owner" : "PioCheck";
  if (!UUID.test(id)) throw gagal(400, "Pertanyaan tidak valid.");
  const satu = async () => (await store.pengajar.daftar("perlu", { id }))[0] || (() => { throw gagal(404, "Pertanyaan sudah dihapus member."); })();

  if (body.action === "draf") {
    const draf = await buatDraf(await satu());
    if (!draf) throw gagal(422, "PioLearn tidak bisa membuat draf untuk pertanyaan ini. Tulis jawabannya sendiri.");
    return { draf };
  }
  if (body.action === "jawab") {
    const jawaban = String(body.jawaban || "").trim();
    if (!jawaban || jawaban.length > 4000) throw gagal(400, "Isi jawaban, paling panjang 4000 huruf.");
    const hasil = await store.pengajar.jawab(id, jawaban, oleh, String(body.lama || ""));
    if (hasil === "bentrok") throw gagal(409, "Pertanyaan ini baru saja dijawab orang lain. Buka lagi untuk melihat jawabannya.");
    if (hasil !== "ok") throw gagal(404, "Pertanyaan sudah dihapus member.");
    let message = "Jawaban terkirim ke member.";
    if (body.simpan === true) {
      try {
        const q = await satu();
        if (!bisaDisimpan(q)) message += " Jawaban ini tidak bisa disimpan untuk PioLearn.";
        else {
          await store.usulan.buat(q.kelas, id, { tanya: rules.saring(q.tanya), jawab: rules.saring(jawaban), oleh });
          message += owner ? " Periksa lagi di Usulan supaya dipakai PioLearn." : " Usulan jawaban menunggu persetujuan Owner.";
        }
      } catch (error) {
        console.error("PioLearn proposal failed", error && (error.status || error.name) || "unknown");
        message += " Usulan untuk PioLearn belum tersimpan.";
      }
    }
    return { message };
  }
  if (body.action === "setujui" || body.action === "tolak") {
    if (!owner) throw gagal(403, "Hanya Owner yang memeriksa usulan jawaban.");
    const usul = (await store.usulan.daftar()).find(u => u.id === id);
    if (!usul) throw gagal(404, "Usulan ini sudah diperiksa.");
    if (body.action === "tolak") { await store.usulan.hapus(usul.kelas, id); return { message: "Usulan dihapus. Jawaban ke member tetap ada." }; }
    const tanya = rules.saring(body.tanya || usul.tanya).trim(), jawab = rules.saring(body.jawaban || usul.jawab).trim();
    if (tanya.length < 5 || tanya.length > 500 || !jawab || jawab.length > 2000) throw gagal(400, "Pertanyaan 5 sampai 500 huruf, jawaban paling panjang 2000 huruf.");
    if (!bisaDisimpan({ kelas: usul.kelas, tanya })) throw gagal(422, "Topik ini dijawab dari info tetap, bukan dari bank jawaban.");
    await store.usulan.setujui(usul.kelas, id, { tanya, jawab, variasi: [], rujukan: [] });
    return { message: "Disetujui. PioLearn memakai jawaban ini untuk pertanyaan serupa." };
  }
  throw gagal(400, "Aksi tidak dikenal.");
}

module.exports = { kabari, daftar, aksi, namaKelas };
