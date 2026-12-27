// Laporan harian PioBot (blueprint: laporan operasional + keputusan/delegasi ke Owner dan PioCheck).
// Satu laporan = 24 jam yang ditutup pukul 21.00 WIB. Disimpan sebagai riwayat pengajuan (tidak ada tabel baru)
// dan dibuka sendiri di menu Laporan harian, tanpa notifikasi berbunyi (keputusan Owner 4 Des 2026).
// Bagian "Kegiatan per agen" (keputusan Owner 4 Des 2026): apa yang dikerjakan PioBot, 3 kepala divisi, dan 9 staf,
// mana yang sampai final, dan tanda ⚠️ untuk yang tidak bekerja atau alurnya salah. Tiap divisi minimal 1 tugas final.
// Sumber: catatan kegiatan kantor 3D (piobot_agent_activity) + riwayat pengajuan ACC Gate.
const { DIVISIONS, AGENTS, BY_ID, KIND_STAFF, agentId } = require("./team");
const pantau = require("../learn/pantau");

const DAY = 86400000;
const WIB = 7 * 3600000;
const CLOSE_HOUR = 21;
const ACTIONS = ["tugas", "laporan", "periksa", "final", "izin", "teguran", "langsung", "ajukan", "gagal"];

// Waktu tutup laporan terakhir yang sudah lewat (ms UTC).
function lastClose(now) {
  const local = new Date(now.getTime() + WIB);
  const close = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), CLOSE_HOUR) - WIB;
  return close <= now.getTime() ? close : close - DAY;
}

const DECISION = { "acc:approve": "ACC", "acc:revise": "minta revisi", "acc:reject": "menolak", arahan: "memberi arahan", create: "menugaskan" };
const short = (v, n = 140) => { const s = String(v || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

// Kegiatan tiap agen dalam satu periode: dari kantor 3D dan dari pengajuan ACC Gate (router n8n / autopilot).
function agentDay(acts, rows, byId) {
  const stat = Object.fromEntries(AGENTS.map(a => [a.id, Object.fromEntries(ACTIONS.map(k => [k, []]))]));
  const add = (agent, action, title) => {
    const s = stat[agentId(agent)];
    const t = short(title);
    if (s && s[action] && t && !s[action].includes(t)) s[action].push(t);
  };
  for (const a of acts) add(a.agent, a.action, a.title || a.note);
  for (const e of rows) {
    const t = byId.get(e.ticket_id);
    if (!t || !KIND_STAFF[t.kind]) continue;
    const staff = KIND_STAFF[t.kind], head = BY_ID[staff].head;
    const office = t.created_by === "kantor-3d"; // kantor 3D sudah tercatat lewat catatan kegiatan
    if (e.action === "create" && !office) { add(head, "tugas", t.title); add(staff, "tugas", t.title); }
    else if (e.action === "report:awaiting_acc" && !office) { add(staff, "laporan", t.title); add(head, "laporan", t.title); }
    else if (e.action === "report:failed") add(staff, "gagal", t.title);
    else if (e.action === "acc:approve" || e.action === "report:done") { add(staff, "final", t.title); add(head, "final", t.title); }
  }
  return stat;
}

function agentStatus(agent, s) {
  const worked = s.laporan.length + s.periksa.length + s.final.length + s.izin.length + s.ajukan.length + (agent.role === "piobot" ? s.tugas.length : 0);
  if (agent.role === "piobot") {
    return worked ? { level: "ok", text: `${s.tugas.length} permintaan diterima, ${s.ajukan.length} diajukan ke ACC${s.final.length ? `, ${s.final.length} selesai tanpa perlu ACC` : ""}` }
      : { level: "warn", text: "Tidak ada kegiatan hari ini, perlu dicek" };
  }
  if (s.final.length) return { level: "ok", text: `${s.final.length} tugas selesai sampai final` };
  if (s.gagal.length) return { level: "warn", text: `${s.gagal.length} tugas gagal, belum ada yang final` };
  if (s.tugas.length && !worked) return { level: "warn", text: `Diberi ${s.tugas.length} tugas tapi tidak melapor` };
  if (worked) return { level: "warn", text: "Bekerja, tapi belum ada tugas yang sampai final" };
  return { level: "warn", text: agent.role === "staf" ? `Tidak ada kegiatan hari ini (tidak diberi tugas oleh ${BY_ID[agent.head].name})` : "Tidak ada kegiatan hari ini, perlu dicek" };
}

function teamReport(acts, rows, byId, opened) {
  const stat = agentDay(acts, rows, byId);
  const agents = AGENTS.map(a => {
    const s = stat[a.id];
    const st = agentStatus(a, s);
    const flags = [
      ...s.teguran.map(t => "Ditegur PioBot: " + t),
      ...s.langsung.map(t => "Menerima chat langsung tanpa lewat " + (a.role === "staf" ? "kepala divisi dan PioBot" : "PioBot") + ": " + t)
    ];
    return {
      id: a.id, name: a.name, role: a.role, division: a.division || null,
      level: flags.length ? "warn" : st.level, status: st.text, flags,
      counts: Object.fromEntries(ACTIONS.map(k => [k, s[k].length])),
      final: s.final, tugas: s.tugas, izin: s.izin
    };
  });
  const divisions = DIVISIONS.map(d => {
    const titles = [...new Set(agents.filter(a => a.division === d.id).flatMap(a => a.final))];
    const ok = titles.length >= 1;
    return { id: d.id, name: d.name, final: titles.length, ok,
      text: ok ? `${titles.length} tugas selesai sampai final` : "Belum ada tugas yang selesai sampai final (target minimal 1 per hari)" };
  });
  const reprimands = agents.reduce((n, a) => n + a.counts.teguran, 0);
  if (reprimands) agents[0].status += `, ${reprimands} teguran ke kepala divisi`;
  const flow = [];
  for (const a of agents) for (const f of a.flags) flow.push(a.name + " · " + f);
  for (const t of opened) {
    if (t.created_by === "kantor-3d" && !(t.request && t.request.kepala)) flow.push(`Pengajuan "${short(t.title, 80)}" dikirim ke ACC tanpa pemeriksaan kepala divisi`);
  }
  const izin = agents.flatMap(a => a.izin.map(t => a.name + ": " + t));
  return { agents, divisions, flow, izin };
}

// Menjawab member di kelas adalah kerja PioLearn juga, tapi bukan "tugas final" untuk target harian divisi.
function addClassWork(team, classes) {
  if (!classes || !classes.piolearn) return;
  const agent = team.agents.find(a => a.id === "piolearn");
  const text = `${classes.piolearn} pertanyaan kelas ditangani`;
  agent.status = agent.status.startsWith("Tidak ada kegiatan") ? text + ", belum ada tugas materi yang final" : agent.status + ", " + text;
}

// classes: hasil pantau.untukLaporan(). null = pertanyaan kelas belum bisa dibaca.
function dailyReport({ tickets, events, complaints, activity, classes = null, role, now = new Date(), days = 7 }) {
  const byId = new Map((tickets || []).map(t => [t.id, t]));
  const title = id => (byId.get(id) || {}).title || "Pengajuan " + String(id).slice(0, 8);
  const latest = lastClose(now);
  const reports = [];
  for (let i = 0; i < days; i += 1) {
    const end = latest - i * DAY;
    const start = end - DAY;
    const inside = iso => { const t = Date.parse(iso); return t > start && t <= end; };
    const rows = (events || []).filter(e => inside(e.created_at));
    const decisions = rows.filter(e => ["owner", "piocheck"].includes(e.actor)).map(e => ({
      actor: e.actor,
      text: DECISION[e.action] || (e.action.startsWith("putusan:") ? "memutuskan" : e.action.startsWith("tahan:") ? (e.action === "tahan:konflik" ? "memberi arahan yang bertentangan" : "mengusulkan perubahan") : e.action === "penerima" ? "mengubah daftar penerima" : e.action),
      title: title(e.ticket_id), note: e.note || "", at: e.created_at
    }));
    const pick = action => [...new Set(rows.filter(e => e.action === action).map(e => e.ticket_id))].map(title);
    // PioCheck tidak menerima keluhan Urgent (hanya Owner).
    const seen = (complaints || []).filter(c => inside(c.created_at) && (role === "owner" || c.priority !== "urgent"));
    const count = list => list.reduce((m, c) => (m[c.priority || "low"] = (m[c.priority || "low"] || 0) + 1, m), {});
    const opened = (tickets || []).filter(t => inside(t.created_at));
    const team = teamReport((activity || []).filter(a => inside(a.created_at)), rows, byId, opened);
    const learn = classes ? pantau.hitung(classes, start, end) : null;
    addClassWork(team, learn);
    reports.push({
      id: new Date(end + WIB).toISOString().slice(0, 10),
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
      drafted: pick("report:awaiting_acc"),
      done: pick("report:done"),
      failed: pick("report:failed"),
      created: pick("create"),
      decisions,
      team,
      classes: learn,
      complaints: { total: seen.length, byPriority: count(seen), answeredByBot: seen.filter(c => (c.priority || "low") === "low").length }
    });
  }
  // Keadaan saat laporan dibuka: yang masih menunggu manusia.
  const waiting = (tickets || []).filter(t => t.status === "awaiting_acc");
  const held = (tickets || []).filter(t => t.status === "ditahan_owner");
  const age = t => Math.max(0, Math.floor((now.getTime() - Date.parse(t.updated_at || t.created_at)) / 3600000));
  const list = rows => rows.map(t => ({ title: t.title, kind: t.kind, hours: age(t) })).sort((a, b) => b.hours - a.hours);
  return { reports, waiting: list(waiting), held: list(held), classesWaiting: classes ? pantau.menunggu(classes, now) : null, activityReady: activity !== null && activity !== undefined };
}

module.exports = { dailyReport, lastClose };
