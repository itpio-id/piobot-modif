// Hak ACC menurut blueprint (blueprint.tsx):
//   media (psmedia), brief (psdraft), jawaban (help)  → ACC PioCheck cukup (Owner juga boleh)
//   rencana/aturan posting (pspost)                   → ACC Owner
//   quotation PioSales (pgquo)                        → ACC PioCheck; barang/jumlah/harga berubah → ACC Owner
//   materi PioLearn (plmateri)                        → PioCheck memeriksa isi DAN Owner mengesahkan versi final + penerima
//   usulan perubahan PioCheck, arahan bertentangan    → ditahan sampai Owner memutuskan
const KINDS = {
  pgquo: "PGQuo · quotation PioSales",
  psdraft: "PSDraft · brief & ide konten",
  psmedia: "PSMedia · aset visual / video 10 dtk / audio",
  pspost: "PSPost · rencana posting bulanan",
  plmateri: "PioLearn · materi kelas / pelatihan",
  help: "PioBot · pertanyaan / bantuan"
};

const AGENT_OF = { pgquo: "piosales", psdraft: "piostudio", psmedia: "piostudio", pspost: "piostudio", plmateri: "piolearn", help: "piobot" };

// Baris tabel quotation yang memuat barang, jumlah, dan harga. null = tabel tidak bisa dibaca.
function quotationItems(content) {
  const lines = String(content || "").split("\n").map(l => l.trim());
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith("|")) continue;
    const head = cells(lines[i]).map(c => c.toLowerCase());
    const item = head.findIndex(c => /item|barang/.test(c));
    const qty = head.findIndex(c => /jumlah|qty/.test(c) && !/harga|total/.test(c));
    const price = head.findIndex(c => /harga/.test(c));
    if (item < 0 || qty < 0 || price < 0) continue;
    const rows = [];
    for (let j = i + 1; j < lines.length && lines[j].startsWith("|"); j += 1) {
      const row = cells(lines[j]);
      if (row.every(c => /^:?-*:?$/.test(c))) continue;
      const name = norm(row[item]);
      if (!name || /^(sub)?total\b|^grand total|^ongkir/.test(name)) continue;
      rows.push([name, digits(row[qty]), digits(row[price])].join("|"));
    }
    return rows.length ? rows.sort() : null;
  }
  return null;
}

function cells(line) {
  return line.replace(/^\||\|$/g, "").split("|").map(c => c.trim());
}
function norm(value) {
  return String(value || "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}
// "Rp 1.250.000" dan "1250000" dianggap sama; teks tanpa angka dibandingkan apa adanya.
function digits(value) {
  const text = norm(value);
  const only = text.replace(/(,\d{1,2}|,-)\s*$/, "").replace(/\D/g, "");
  return only || text;
}

// Apakah barang/jumlah/harga quotation berbeda dari versi pertama? Tidak bisa dipastikan = dianggap berubah.
function quotationChanged(row) {
  if (Number(row.version || 0) <= 1) return false;
  const before = quotationItems(row.result && row.result.baseline);
  const after = quotationItems(row.result && row.result.content);
  if (!before || !after) return true;
  return before.join("\n") !== after.join("\n");
}

// need: "any" = PioCheck atau Owner · "owner" = hanya Owner · "both" = PioCheck dan Owner
function approvalPolicy(row) {
  if (row.kind === "pspost") return { need: "owner", reason: "Rencana dan aturan posting hanya bisa di-ACC Owner." };
  if (row.kind === "plmateri") return { need: "both", reason: "Materi terbit setelah PioCheck memeriksa isi dan Owner mengesahkan versi final serta daftar penerima." };
  if (row.kind === "pgquo" && quotationChanged(row)) return { need: "owner", reason: "Barang, jumlah, atau harga quotation berubah dari versi 1: hanya Owner yang bisa ACC." };
  if (row.kind === "psmedia") return { need: "any", reason: "ACC media cukup oleh PioCheck." };
  return { need: "any", reason: "" };
}

// Daftar akun Google penerima materi: dipisah koma, spasi, titik koma, atau baris baru.
function parseRecipients(value) {
  const parts = (Array.isArray(value) ? value : String(value || "").split(/[\s,;]+/)).map(v => String(v).trim().toLowerCase()).filter(Boolean);
  const valid = [], invalid = [];
  for (const email of parts) {
    if (!/^[^\s@<>]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || email.length > 120) invalid.push(email.slice(0, 60));
    else if (!valid.includes(email)) valid.push(email);
  }
  return { valid: valid.slice(0, 200), invalid, tooMany: valid.length > 200 };
}

// Arahan manusia terakhir di riwayat (untuk membandingkan dengan arahan baru).
function lastDirection(row, events) {
  for (let i = (events || []).length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (!["owner", "piocheck"].includes(e.actor)) continue;
    if (e.action === "create") {
      const brief = (row.request && row.request.brief) || row.title;
      return { actor: e.actor, action: "create", text: brief, at: e.created_at };
    }
    const m = /^(?:acc:(approve|revise|reject)|(arahan)|putusan:\w+)$/.exec(e.action);
    if (!m) continue;
    return { actor: e.actor, action: m[1] || "arahan", text: e.note || "", at: e.created_at };
  }
  return null;
}

// Status setelah putusan "jalankan instruksi ini": ada draf = revisi, belum ada = kerjakan dari awal.
function reworkStatus(row) {
  return row.result && row.result.content ? "revision" : "new";
}

// Status yang dipulihkan bila Owner membatalkan perubahan yang ditahan.
function restoredStatus(row, from) {
  if (from === "processing") return reworkStatus(row);
  if (["new", "awaiting_acc", "revision", "approved", "rejected"].includes(from)) return from;
  return reworkStatus(row);
}

module.exports = { KINDS, AGENT_OF, approvalPolicy, quotationItems, quotationChanged, parseRecipients, lastDirection, reworkStatus, restoredStatus };
