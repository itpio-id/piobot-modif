#!/usr/bin/env node
// Audit alur PioAssist terhadap blueprint (blueprint.tsx = sumber kebenaran alur kerja).
//
//   node scripts/audit-blueprint.cjs                         # cek kode di repo (laptop)
//   node scripts/audit-blueprint.cjs --md laporan.md         # + tulis laporan markdown
//   node scripts/audit-blueprint.cjs --live --json           # di kontainer web: baca data server (GET saja)
//   node scripts/audit-blueprint.cjs --live-json hasil.json  # gabungkan hasil --live ke laporan repo
//
// Status: LULUS = sesuai blueprint, PERHATIAN = sebagian / hanya lewat percakapan, GAGAL = belum ada.
// Kode keluar 1 bila ada GAGAL. Mode --live hanya membaca (GET), tidak pernah menulis ke database.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PASS = "LULUS", WARN = "PERHATIAN", FAIL = "GAGAL";

function read(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), "utf8"); } catch { return ""; }
}

function check(area, id, rule, status, evidence, fix = "") {
  return { area, id, rule, status, evidence, fix };
}

// Ambil daftar subagen per kepala divisi dari blueprint.tsx.
function blueprintTeam(src) {
  const block = (src.match(/const subagents = \{([\s\S]*?)\n\} as const/) || [])[1] || "";
  const team = {};
  for (const m of block.matchAll(/(\w+): \[([\s\S]*?)\n  \],/g)) {
    team[m[1]] = [...m[2].matchAll(/\['(\w+)'/g)].map(x => x[1]);
  }
  return team;
}

function workflow(src, key) {
  const start = src.indexOf(`key: '${key}'`);
  if (start < 0) return "";
  const next = src.indexOf("key: '", start + 10);
  return src.slice(start, next < 0 ? undefined : next);
}

function staticChecks() {
  const out = [];
  const bp = read("blueprint.tsx");
  if (!bp) return [check("Dasar", "B0", "blueprint.tsx ada", FAIL, "blueprint.tsx tidak ditemukan", "Jalankan dari folder repo pio-bot.")];
  let tim = { agents: [] };
  try { tim = JSON.parse(read("deploy/ec2/hermes3d/tim-pio.json")); } catch { /* dicek di bawah */ }
  const agents = tim.agents || [];
  const byName = Object.fromEntries(agents.map(a => [a.name.toLowerCase(), a]));
  const byId = Object.fromEntries(agents.map(a => [a.id, a]));
  const instr = name => (byName[name.toLowerCase()] || {}).instructions || "";

  // ---- 1. Tim dan rantai komando ----
  const team = blueprintTeam(bp);
  const heads = Object.keys(team);
  const problems = [];
  const root = byName.piobot;
  if (!root) problems.push("PioBot tidak ada");
  for (const head of heads) {
    const h = byName[head.toLowerCase()];
    if (!h) { problems.push(head + " tidak ada"); continue; }
    if (root && h.parent !== root.id) problems.push(`${head} tidak melapor ke PioBot`);
    for (const staff of team[head]) {
      const s = byName[staff.toLowerCase()];
      if (!s) problems.push(staff + " tidak ada");
      else if (s.parent !== h.id) problems.push(`${staff} tidak melapor ke ${head}`);
    }
  }
  const expected = 1 + heads.length + heads.reduce((n, h) => n + team[h].length, 0);
  out.push(check("Tim", "T1", `Tim sesuai blueprint: PioBot → ${heads.join(", ")} → ${expected - 1 - heads.length} staf`,
    problems.length || agents.length !== expected ? FAIL : PASS,
    problems.length ? problems.join("; ") : `${agents.length} agen, semua atasan cocok (tim-pio.json)`,
    "Samakan deploy/ec2/hermes3d/tim-pio.json dengan daftar subagen di blueprint."));

  const patch = read("deploy/ec2/hermes3d/team.patch");
  const delegOk = /parentId === agentId/.test(patch) && /Tugaskan hanya bawahanmu sendiri/.test(patch);
  out.push(check("Tim", "T2", "Subagen hanya menerima tugas dari kepala divisinya",
    delegOk ? PASS : FAIL, delegOk ? "Adapter kantor 3D hanya meneruskan @tugas ke bawahan langsung (team.patch)" : "Aturan bawahan langsung tidak ditemukan di team.patch"));

  const pb = instr("PioBot");
  const submit = /acc_ajukan\.py/.test(pb) && Boolean(read("docker/hermes-scripts/acc_ajukan.py")) && Boolean(read("docker/n8n/workflows/pbAccSubmit00001.json"));
  const mediaRule = /gambar, video, dan audio[^.]*PioCheck/i.test(pb);
  const changeRule = /perubahan[^.]*ACC Owner/i.test(pb);
  const askRule = /tanyakan ke pengguna/i.test(pb);
  out.push(check("PioBot", "P1", "PioBot: media → ACC PioCheck, perubahan → ACC Owner, celah → tanya pengguna",
    mediaRule && changeRule && askRule ? WARN : FAIL,
    `Ada di instruksi PioBot (media ${mediaRule ? "ya" : "tidak"}, perubahan ${changeRule ? "ya" : "tidak"}, tanya ${askRule ? "ya" : "tidak"}). ${submit ? "Hasil kantor 3D bisa diajukan jadi tiket ACC Gate (acc_ajukan.py), tetapi kewajiban mengajukannya masih instruksi agen." : "Di kantor 3D ini hanya aturan percakapan: sistem tidak menahan apa pun."}`,
    submit ? "Uji di kantor 3D bahwa PioBot benar-benar mengajukan hasilnya; ACC tiketnya sudah dikunci server." : "Hasil akhir dari kantor 3D dijadikan tiket ACC Gate supaya ACC-nya terkunci dan tercatat."));

  const pgask = instr("PGAsk"), pgriset = instr("PGRiset"), pgquo = instr("PGQuo") + instr("PioSales");
  const salesOk = /satu rangkuman pertanyaan/i.test(pgask) && /Shopee/.test(pgriset) && /Tokopedia/.test(pgriset) && /Facebook Marketplace/.test(pgriset)
    && ["identitas customer", "harga", "S&K", "garansi"].every(w => pgquo.toLowerCase().includes(w.toLowerCase()));
  out.push(check("PioSales", "S1", "PGAsk satu rangkuman pertanyaan, PGRiset Shopee/Tokopedia/FB Marketplace, PGQuo lengkap (customer, item, harga, S&K, garansi)",
    salesOk ? PASS : FAIL, salesOk ? "Semua ada di instruksi staf PioSales" : "Ada instruksi staf PioSales yang kurang"));

  // ---- 2. ACC Gate (yang dijaga sistem) ----
  const tickets = read("api/tickets.js");
  const page = read("acc.html");
  const schema = read("supabase/piobot_blueprint_acc.sql");
  const router = read("docker/n8n/workflows/pbRouterTiket001.json");
  // Aturan hak ACC diuji dari fungsinya, bukan hanya dicari teksnya.
  let accRules = null;
  try { accRules = require(path.join(ROOT, "api/_lib/acc/rules.js")); } catch { /* belum ada */ }
  const need = row => accRules ? accRules.approvalPolicy(row).need : "";
  const enforced = /approvalPolicy/.test(tickets) && /policy\.need === "owner" && actor !== "owner"\) throw fail\(403/.test(tickets);

  const kinds = accRules ? Object.keys(accRules.KINDS) : [];
  const salesKind = kinds.includes("pgquo") && /'pgquo'/.test(schema) && /piosales-pgquo/.test(router) && Boolean(read("docker/hermes-skills/piobot/piosales-pgquo/SKILL.md"));
  out.push(check("ACC Gate", "A1", "Quotation PioSales menunggu ACC PioCheck (dengan jejak)",
    salesKind ? PASS : FAIL,
    salesKind ? "Jenis tiket pgquo di ACC Gate, skill piosales-pgquo di router; barang/jumlah/harga berubah dari versi 1 = ACC Owner." : `Jenis tiket ACC Gate: ${kinds.join(", ") || "-"}. Tidak ada tiket quotation PioSales yang lengkap.`,
    "Tambah jenis tiket pgquo (quotation) di ACC Gate; perubahan item/harga butuh ACC Owner."));

  const roleSplit = enforced && need({ kind: "pspost" }) === "owner" && need({ kind: "psmedia" }) === "any"
    && need({ kind: "pgquo", version: 2, result: {} }) === "owner" && /usulan/.test(tickets);
  out.push(check("ACC Gate", "A2", "Pembagian hak ACC: perubahan aturan/posting & versi final PioLearn = Owner; media = PioCheck",
    roleSplit ? PASS : FAIL,
    roleSplit ? "Server menolak (403) PioCheck untuk pspost dan quotation yang berubah; usulan revisi PioCheck ditahan sampai Owner memutuskan; media cukup PioCheck." : "Owner dan PioCheck bisa menyetujui semua jenis tiket, termasuk pspost (perubahan aturan posting) yang menurut blueprint harus ACC Owner.",
    "Batasi tombol Setujui untuk pspost (dan pgquo dengan perubahan harga) hanya untuk Owner."));

  const logsActor = /logEvent\(updated\.id, actor, "acc:"/.test(tickets) && /created_by/.test(tickets);
  const hasVersion = /add column if not exists version/.test(schema) && /'content', merged/.test(schema) && /body\.version/.test(tickets);
  out.push(check("ACC Gate", "A3", "PioBot mencatat siapa memberi arahan, agen tujuan, hasil, dan versi yang ditinjau",
    logsActor ? (hasVersion ? PASS : WARN) : FAIL,
    `${logsActor ? "Pembuat tiket dan setiap keputusan (owner/piocheck + catatan + jam) tercatat di piobot_ticket_events." : "Keputusan tidak tercatat."} ${hasVersion ? "Tiap draf bernomor versi, isinya disimpan di riwayat, dan ACC menyebut versinya." : "Nomor versi draf belum ada."}`,
    "Simpan nomor versi draf (v1, v2, …) di tiap hasil agen agar ACC menunjuk versi yang pasti."));

  const held = /ditahan_owner/.test(schema) && /holdForOwner/.test(tickets) && /async function resolveHold/.test(tickets) && /data-a="decide"/.test(page);
  out.push(check("ACC Gate", "A4", "PioBot menahan pekerjaan bila arahan bertentangan; Owner melihat kedua arahan dan memutuskan",
    held ? PASS : FAIL,
    held ? "Status ditahan_owner: dua keputusan berbeda atas versi yang sama atau arahan baru dari orang lain ditahan; Owner melihat keduanya di /acc, putusannya jadi catatan baru. Pertentangan di obrolan bebas tidak dideteksi otomatis." : "Belum ada: tiket tidak punya status ditahan atau pembanding dua arahan.",
    "Tambah status 'ditahan_owner' di tiket + tampilan dua arahan di /acc."));

  const reviseOk = /Tulis catatan revisi/.test(tickets) && /revision_note/.test(router);
  out.push(check("ACC Gate", "A5", "Revisi: catatan wajib, agen menerima catatan + draf sebelumnya",
    reviseOk ? PASS : FAIL, reviseOk ? "Catatan wajib di /acc dan diteruskan router n8n ke agen" : "Catatan revisi tidak sampai ke agen"));

  const atomic = /status=eq\.awaiting_acc/.test(tickets);
  out.push(check("ACC Gate", "A6", "Keputusan hanya untuk tiket yang menunggu ACC, tidak bisa dobel",
    atomic ? PASS : FAIL, atomic ? "Dicek di query database (atomik)" : "Tidak ada penjaga status"));

  const autoNext = /async function forwardToMedia/.test(tickets) && /await forwardToMedia\(updated\)/.test(tickets);
  out.push(check("ACC Gate", "A7", "Setelah ACC, PioBot meneruskan ke langkah berikutnya (mis. brief → PSMedia)",
    autoNext ? PASS : WARN, autoNext ? "ACC brief PSDraft otomatis membuat tiket PSMedia (sekali; bisa dimatikan saat ACC)" : "Tiket lanjutan masih dibuat manusia.",
    "Tombol 'Lanjut ke PSMedia' di tiket psdraft yang disetujui."));

  const code = ["api", "docker", "deploy"].map(dir => {
    const files = [];
    const walk = d => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const rel = path.join(d, e.name);
      if (e.isDirectory()) { if (!/node_modules|backup/.test(e.name)) walk(rel); }
      else if (/\.(js|cjs|py|json|sh)$/.test(e.name)) files.push(read(rel));
    } };
    try { walk(dir); } catch { /* folder tidak ada */ }
    return files.join("\n");
  }).join("\n");
  const autopost = /graph\.facebook\.com|media_publish|open\.tiktokapis\.com|\/v2\/post\/publish/i.test(code);
  out.push(check("ACC Gate", "A8", "Tidak ada posting/kirim otomatis sebelum ACC (posting tetap oleh manusia)",
    autopost ? FAIL : PASS, autopost ? "Ditemukan pemanggilan API posting media sosial" : "Tidak ada pemanggilan API posting Instagram/TikTok di kode"));

  // ---- 3. Divisi dan jadwal ----
  const learnWf = workflow(bp, "learn");
  const recipients = /penerima/i.test(learnWf);
  const recipImpl = enforced && need({ kind: "plmateri" }) === "both" && /add column if not exists recipients/.test(schema) && /async function setRecipients/.test(tickets) && /data-f="recipients"/.test(page);
  out.push(check("PioLearn", "L1", "Owner meng-ACC versi final dan daftar penerima sebelum publikasi",
    !recipients ? PASS : recipImpl ? PASS : FAIL,
    recipImpl ? "plmateri butuh ACC PioCheck (isi) dan Owner (versi final + daftar akun Google penerima); penerima berubah = ACC Owner ulang. Publikasi ke web member belum ada." : "Tiket plmateri tidak punya daftar penerima dan tidak ada ACC Owner khusus versi final.",
    "Tambah kolom 'penerima' di tiket plmateri; Setujui versi final hanya oleh Owner."));
  const clickup = /ClickUp/.test(instr("PLBuild"));
  out.push(check("PioLearn", "L2", "PLBuild menyusun materi dan latihan di ClickUp", clickup ? PASS : WARN, clickup ? "Ada di instruksi PLBuild" : "ClickUp tidak disebut di instruksi PLBuild"));

  const pspostCron = /tgl 28|day.*28|28 \*|"28"/i.test(read("docker/n8n/workflows/pbPSPostCron0001.json")) && Boolean(read("docker/hermes-scripts/piobot_pspost_monthly.py"));
  const pspostSkill = read("docker/hermes-skills/piobot/piostudio-pspost/SKILL.md");
  const research = /apify_riset/.test(pspostSkill) && /rag-web-browser/.test(read("docker/hermes-scripts/apify_riset.py")) && /tanggal pemeriksaan/i.test(pspostSkill);
  out.push(check("PioStudio", "D1", "PSPost riset aturan algoritma tiap tanggal 28, perubahan → ACC Owner",
    pspostCron && research ? (roleSplit ? PASS : WARN) : FAIL,
    `${pspostCron ? "Cron tgl 28 09.00 aktif di kode" : "Cron tgl 28 tidak ditemukan"}; ${research ? "riset Google lewat Apify, mencatat sumber dan tanggal cek" : "riset Google dengan tanggal cek tidak ditemukan"}. ${roleSplit ? "ACC hasilnya hanya Owner." : "ACC hasilnya belum dibatasi Owner (lihat A2)."}`));
  const psmedia = instr("PSMedia");
  const mediaOk = /logo/i.test(psmedia) && /(tidak|jangan)[^.]*posting|memposting/i.test(psmedia);
  out.push(check("PioStudio", "D2", "PSMedia memakai logo ITPIO asli dan tidak pernah memposting", mediaOk ? PASS : FAIL, mediaOk ? "Ada di instruksi PSMedia" : "Aturan logo/posting tidak ditemukan"));

  // Hanya kode sungguhan (bukan komentar): fungsi/tabel laporan harian.
  const report = /function\s+\w*(dailyReport|laporanHarian)|def\s+\w*laporan_harian|piobot_daily_reports/i.test(read("api/cron/reminders.js") + read("docker/hermes-scripts/piobot_reminders.py") + code);
  out.push(check("Jadwal", "J1", "Rapat 19.00 dan laporan harian 21.00 ke Owner",
    WARN, report ? "Laporan harian 21.00 sungguhan ada di menu Laporan harian /acc. Rapat 19.00 masih animasi kantor 3D." : "Baru animasi kantor 3D; laporan sungguhan belum ada.",
    report ? "Rapat 19.00 sengaja animasi (blueprint hanya meminta ringkasan harian); menu yang sama menyusul di aplikasi Android." : "Buat laporan harian."));

  // ---- 4. Chat pelanggan (PioBot di /bantuan) ----
  const chat = read("api/_lib/help/chat.js"), admin = read("api/_lib/help/admin.js"), rules = read("api/_lib/help/rules.js");
  const buyOk = /setPriority\(complaint, "urgent"/.test(chat) && /customerExample/.test(chat) && /function kak/.test(chat);
  out.push(check("Pelanggan", "C1", "Calon pembeli → Urgent ke Owner; disapa Kak <nama>; contoh web/screenshot diteruskan ke Owner",
    buyOk ? PASS : FAIL, buyOk ? "Ada di api/_lib/help/chat.js (diuji test/help-v2.test.cjs)" : "Bagian alur pembeli tidak lengkap"));
  const staffBlocked = /urgent/.test(admin) && /403/.test(admin);
  out.push(check("Pelanggan", "C2", "Tiket Urgent hanya untuk Owner (PioCheck tidak melihat/menyentuh)", staffBlocked ? PASS : FAIL,
    staffBlocked ? "Server menolak (403), bukan hanya disembunyikan di layar" : "Tidak ada penjaga di server"));
  const linkOk = /function allowedLink/.test(rules) && /checkPromises/.test(chat);
  out.push(check("Pelanggan", "C3", "PioBot tidak menjanjikan refund/diskon/tanggal dan hanya memberi link resmi", linkOk ? PASS : FAIL,
    linkOk ? "Pemeriksa janji + daftar link dijalankan server" : "Pemeriksa tidak ditemukan"));

  // ---- 5. Aturan keamanan Owner ----
  const svc = read("deploy/ec2/hermes3d/hermes3d.service") + read("deploy/ec2/hermes3d/hermes3d-adapter.service");
  const compose = read("deploy/ec2/docker-compose.yml");
  const hermesBlock = (compose.match(/\n  hermes-agent:[\s\S]*?(?=\n  [\w-]+:\n)/) || [""])[0];
  const localOnly = /HOST=127\.0\.0\.1/.test(svc) && /127\.0\.0\.1:18789/.test(svc) && !/\n\s+ports:/.test(hermesBlock);
  out.push(check("Keamanan", "K1", "Hermes3D dan Hermes hanya listen di 127.0.0.1", localOnly ? PASS : FAIL,
    localOnly ? "Hermes3D 127.0.0.1:3000, adapter 127.0.0.1:18789, hermes-agent tanpa port publik" : "Ada layanan Hermes yang terbuka"));
  return out;
}

// ---- Mode --live: dijalankan di kontainer web, hanya GET ----
async function liveChecks() {
  const { supabaseRequest } = require(fs.existsSync("/app/api/_lib/integrations.js") ? "/app/api/_lib/integrations" : path.join(ROOT, "api/_lib/integrations"));
  const out = [];
  const now = Date.now();
  const hours = iso => Math.round((now - Date.parse(iso)) / 36e5);
  const tickets = await supabaseRequest("piobot_tickets?select=id,kind,status,created_by,updated_at,created_at&order=created_at.desc&limit=500") || [];
  const waiting = tickets.filter(t => t.status === "awaiting_acc");
  const oldest = waiting.reduce((m, t) => Math.max(m, hours(t.updated_at || t.created_at)), 0);
  const perKind = waiting.reduce((m, t) => (m[t.kind] = (m[t.kind] || 0) + 1, m), {});
  out.push(check("Server", "X1", "Antrean ACC tidak menumpuk (human in the loop berjalan)",
    !waiting.length ? PASS : oldest > 72 ? FAIL : WARN,
    `${waiting.length} tiket menunggu ACC (${Object.entries(perKind).map(([k, n]) => k + " " + n).join(", ") || "-"}), paling lama ${oldest} jam.`,
    "Putuskan tiket di pioassist.itpio.id/acc (Setujui / Revisi / Tolak)."));
  const events = await supabaseRequest("piobot_ticket_events?select=action,actor,created_at&action=like.acc:*&order=created_at.desc&limit=200") || [];
  out.push(check("Server", "X2", "Ada keputusan manusia yang tercatat (ACC/revisi/tolak)",
    events.length ? PASS : WARN, events.length ? `${events.length} keputusan, terakhir ${events[0].created_at.slice(0, 16)} oleh ${events[0].actor}` : "Belum pernah ada keputusan ACC sama sekali."));
  const autoWaiting = waiting.filter(t => t.created_by === "autopilot");
  const capped = ["psdraft", "plmateri"].filter(k => autoWaiting.filter(t => t.kind === k).length >= 2);
  out.push(check("Server", "X3", "Autopilot pagi tidak tertahan batas 2 tiket per jenis",
    capped.length ? WARN : PASS, capped.length ? `Autopilot berhenti membuat tiket ${capped.join(", ")} sampai antrean diputuskan.` : "Autopilot punya ruang membuat tiket baru."));
  const failed = tickets.filter(t => t.status === "failed" && hours(t.updated_at || t.created_at) < 24 * 7);
  out.push(check("Server", "X4", "Tidak ada tiket gagal 7 hari terakhir", failed.length ? WARN : PASS, failed.length ? `${failed.length} tiket gagal` : "Tidak ada"));
  let v2 = true;
  try { await supabaseRequest("piobot_complaints?select=priority&limit=1"); } catch (error) { v2 = !(error && error.status === 400); }
  out.push(check("Server", "X5", "Database keluhan v2 (prioritas Urgent/Hard/Medium/Low) sudah dipasang",
    v2 ? PASS : FAIL, v2 ? "Kolom priority ada" : "supabase/piobot_keluhan_v2.sql belum dijalankan: notifikasi Urgent ke HP belum bisa jalan.",
    "Jalankan supabase/piobot_keluhan_v2.sql di Supabase SQL Editor."));
  const devices = await supabaseRequest("piobot_push_subscriptions?select=role") || [];
  const owners = devices.filter(d => (d.role || "owner") === "owner").length;
  const checkers = devices.length - owners;
  out.push(check("Server", "X6", "HP Owner terdaftar untuk notifikasi (kabar Urgent hanya ke Owner)",
    owners ? PASS : FAIL, `HP terdaftar: Owner ${owners}, PioCheck ${checkers}.`,
    "Login sebagai Owner di pioassist.itpio.id dari HP Owner, lalu aktifkan notifikasi."));
  let acc = true;
  try { await supabaseRequest("piobot_tickets?select=version,hold,recipients&limit=1"); } catch (error) { acc = !(error && error.status === 400); }
  out.push(check("Server", "X7", "Database ACC Gate blueprint (versi, putusan Owner, penerima, quotation) sudah dipasang",
    acc ? PASS : FAIL, acc ? "Kolom version, hold, recipients ada" : "supabase/piobot_blueprint_acc.sql belum dijalankan: A1, A3, A4, L1 belum berlaku di server.",
    "Jalankan supabase/piobot_blueprint_acc.sql di Supabase SQL Editor, lalu pasang web dan workflow baru."));
  return out;
}

function toText(rows) {
  const icon = { [PASS]: "✔", [WARN]: "!", [FAIL]: "✖" };
  let area = "";
  const lines = [];
  for (const r of rows) {
    if (r.area !== area) { area = r.area; lines.push("\n== " + area); }
    lines.push(`${icon[r.status]} ${r.status.padEnd(9)} ${r.id} ${r.rule}\n            ${r.evidence}${r.status !== PASS && r.fix ? "\n            Saran: " + r.fix : ""}`);
  }
  const count = s => rows.filter(r => r.status === s).length;
  lines.push(`\nRingkasan: ${count(PASS)} lulus, ${count(WARN)} perhatian, ${count(FAIL)} gagal (dari ${rows.length} cek).`);
  return lines.join("\n");
}

function toMarkdown(rows) {
  const count = s => rows.filter(r => r.status === s).length;
  const esc = s => String(s || "").replace(/\|/g, "\\|");
  const lines = [
    "# Audit alur PioAssist vs blueprint",
    "",
    `Dibuat: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC oleh \`scripts/audit-blueprint.cjs\`. Sumber kebenaran: \`blueprint.tsx\`.`,
    "",
    `**Ringkasan: ${count(PASS)} lulus, ${count(WARN)} perhatian, ${count(FAIL)} gagal** (dari ${rows.length} cek).`,
    "",
    "LULUS = sesuai blueprint · PERHATIAN = sebagian, atau hanya lewat percakapan · GAGAL = belum ada di sistem.",
    "",
    "| # | Bagian | Aturan blueprint | Status | Bukti | Saran |",
    "|---|---|---|---|---|---|"
  ];
  for (const r of rows) lines.push(`| ${r.id} | ${r.area} | ${esc(r.rule)} | **${r.status}** | ${esc(r.evidence)} | ${r.status === PASS ? "" : esc(r.fix)} |`);
  return lines.join("\n") + "\n";
}

async function main() {
  const args = process.argv.slice(2);
  const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  let rows = [];
  if (args.includes("--live")) rows = await liveChecks();
  else {
    rows = staticChecks();
    const liveFile = opt("--live-json");
    if (liveFile) rows = rows.concat(JSON.parse(fs.readFileSync(liveFile, "utf8")));
  }
  if (args.includes("--json")) process.stdout.write(JSON.stringify(rows));
  else console.log(toText(rows));
  const md = opt("--md");
  if (md) fs.writeFileSync(md, toMarkdown(rows));
  process.exitCode = rows.some(r => r.status === FAIL) ? 1 : 0;
}

if (require.main === module) main().catch(error => { console.error("Audit gagal:", error.message); process.exit(2); });
module.exports = { staticChecks, liveChecks, blueprintTeam, toMarkdown, PASS, WARN, FAIL };
