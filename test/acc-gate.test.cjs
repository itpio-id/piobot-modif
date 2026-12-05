const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

// ACC Gate sesuai blueprint: hak ACC, usulan perubahan, arahan bertentangan, penerima PioLearn,
// versi draf, terusan ke PSMedia, dan laporan harian. Database dan sesi dipalsukan.
process.env.INTEGRATION_SECRET = process.env.INTEGRATION_SECRET || crypto.randomBytes(32).toString("hex");
const integrations = require("../api/_lib/integrations");
const db = { piobot_tickets: [], piobot_ticket_events: [], piobot_complaints: [] };
let clock = Date.parse("2026-12-04T03:00:00.000Z");
const stamp = () => new Date(clock += 1000).toISOString();

function matches(row, params) {
  for (const [key, raw] of params) {
    if (["select", "order", "limit"].includes(key)) continue;
    const [column, inner] = key.split("->>");
    const value = inner ? (row[column] || {})[inner] : row[column];
    if (raw.startsWith("eq.")) { if (String(value) !== raw.slice(3)) return false; }
    else if (raw.startsWith("in.(")) { if (!raw.slice(4, -1).split(",").includes(String(value))) return false; }
    else if (raw.startsWith("gte.")) { if (!(String(value) >= raw.slice(4))) return false; }
  }
  return true;
}

integrations.supabaseRequest = async (path, options = {}) => {
  const [table, query = ""] = path.split("?");
  const search = new URLSearchParams(query);
  const rows = db[table];
  if (!rows) throw Object.assign(new Error("tabel tidak ada: " + table), { status: 404 });
  const method = options.method || "GET";
  const body = options.body ? JSON.parse(options.body) : null;
  if (method === "GET") {
    let found = rows.filter(row => matches(row, [...search]));
    if (/desc/.test(search.get("order") || "")) found = found.slice().reverse();
    return structuredClone(found.slice(0, Number(search.get("limit") || 1000)));
  }
  if (method === "POST") {
    const now = stamp();
    const row = { id: crypto.randomUUID(), created_at: now, updated_at: now, ...(table === "piobot_tickets" ? { status: "new", version: 0, acc: {}, recipients: [], hold: null, result: null } : {}), ...body };
    rows.push(row);
    return [structuredClone(row)];
  }
  if (method === "PATCH") {
    const changed = rows.filter(row => matches(row, [...search]));
    changed.forEach(row => Object.assign(row, body, { updated_at: stamp() }));
    return structuredClone(changed);
  }
  return null;
};

let session = null;
const authPath = require.resolve("../api/_lib/auth");
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: {
  requireRole: async (req, res, roles) => {
    if (!session || !roles.includes(session.role)) { res.status(403).json({ error: "Tidak boleh." }); return null; }
    return session;
  },
  verifyAuth: async () => session
} };

const handler = require("../api/tickets");
const rules = require("../api/_lib/acc/rules");
const { dailyReport, lastClose } = require("../api/_lib/acc/report");

const OWNER = { role: "owner", email: "owner@contoh.id" };
const CHECK = { role: "staff", username: "cek" };

async function call(who, body, url = "/api/tickets") {
  session = who;
  const req = { method: body ? "POST" : "GET", body, url, headers: {} };
  const res = { statusCode: 200, payload: null, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; } };
  await handler(req, res);
  return res;
}

function reset() {
  for (const rows of Object.values(db)) rows.length = 0;
}

// Tiket yang drafnya sudah dilaporkan agen dan menunggu ACC.
function seed(kind, extra = {}, createdBy = "autopilot") {
  const now = stamp();
  const row = { id: crypto.randomUUID(), kind, title: "Uji " + kind, request: { brief: "isi" }, status: "awaiting_acc", result: { content: "draf", version: 1 }, version: 1, acc: {}, recipients: [], hold: null, created_by: createdBy, created_at: now, updated_at: now, ...extra };
  db.piobot_tickets.push(row);
  if (["owner", "piocheck"].includes(createdBy)) db.piobot_ticket_events.push({ ticket_id: row.id, actor: createdBy, action: "create", note: "isi", created_at: now });
  return row;
}
const stored = id => db.piobot_tickets.find(t => t.id === id);
const act = (who, row, action, more = {}) => call(who, { action, id: row.id, version: stored(row.id).version, ...more });

test("A2: posting plans need the Owner; media is enough with PioCheck", async () => {
  reset();
  const plan = seed("pspost"), media = seed("psmedia");
  const refused = await act(CHECK, plan, "approve");
  assert.equal(refused.statusCode, 403);
  assert.equal(stored(plan.id).status, "awaiting_acc");
  assert.equal((await act(OWNER, plan, "approve")).statusCode, 200);
  assert.equal(stored(plan.id).status, "approved");
  assert.equal((await act(CHECK, media, "approve")).statusCode, 200);
  assert.equal(stored(media.id).status, "approved");
});

test("A3: a decision names the version it reviewed, and that version is recorded", async () => {
  reset();
  const row = seed("psmedia", { version: 2 });
  assert.equal((await call(OWNER, { action: "approve", id: row.id })).statusCode, 400);
  assert.equal((await call(OWNER, { action: "approve", id: row.id, version: 1 })).statusCode, 409);
  assert.equal((await act(OWNER, row, "approve")).statusCode, 200);
  assert.deepEqual(db.piobot_ticket_events.at(-1).data, { version: 2 });
});

test("PioCheck's change proposal waits for the Owner before any agent touches it", async () => {
  reset();
  const row = seed("psmedia");
  const held = await act(CHECK, row, "revise", { note: "ganti warna" });
  assert.equal(held.payload.item.status, "ditahan_owner");
  assert.equal(held.payload.item.hold.type, "usulan");
  assert.equal((await call(CHECK, { action: "decide", id: row.id, pick: "0" })).statusCode, 403);
  assert.equal((await call(OWNER, { action: "decide", id: row.id, pick: "0" })).statusCode, 200);
  assert.equal(stored(row.id).status, "revision");
  assert.equal(stored(row.id).revision_note, "ganti warna");
});

test("the Owner can drop a proposal: the draft goes back to waiting for ACC", async () => {
  reset();
  const row = seed("psmedia");
  await act(CHECK, row, "revise", { note: "ganti" });
  await call(OWNER, { action: "decide", id: row.id, pick: "batal" });
  assert.equal(stored(row.id).status, "awaiting_acc");
  assert.equal(stored(row.id).hold, null);
});

test("A4: opposite decisions on the same version are held; the Owner sees both and history keeps both", async () => {
  reset();
  const row = seed("psmedia");
  await act(OWNER, row, "approve");
  const clash = await act(CHECK, row, "revise", { note: "logo salah" });
  assert.equal(clash.payload.item.status, "ditahan_owner");
  assert.deepEqual(clash.payload.item.hold.items.map(i => i.actor + ":" + i.action), ["owner:approve", "piocheck:revise"]);
  await call(OWNER, { action: "decide", id: row.id, pick: "1" });
  assert.equal(stored(row.id).status, "revision");
  const actions = db.piobot_ticket_events.map(e => e.action);
  assert.deepEqual(actions, ["acc:approve", "tahan:konflik", "putusan:1"]);
  assert.match(db.piobot_ticket_events.at(-1).data.directions, /Owner.*PioCheck/);
});

test("A4: a new direction from a second person is held; a correction by the Owner is a new record", async () => {
  reset();
  const row = seed("psdraft", { status: "revision" }, "owner");
  const clash = await call(CHECK, { action: "arahan", id: row.id, note: "ubah jadi promo" });
  assert.equal(clash.payload.item.hold.type, "konflik");
  await call(OWNER, { action: "decide", id: row.id, pick: "koreksi", note: "tetap edukasi" });
  assert.equal(stored(row.id).status, "revision");
  assert.equal(stored(row.id).revision_note, "tetap edukasi");
  assert.equal(db.piobot_ticket_events.length, 3);
});

test("L1: learning material needs PioCheck and the Owner on the same version and recipient list", async () => {
  reset();
  const row = seed("plmateri");
  assert.equal((await act(OWNER, row, "approve")).statusCode, 400);
  assert.equal((await call(OWNER, { action: "recipients", id: row.id, recipients: "bukan-email" })).statusCode, 400);
  await call(OWNER, { action: "recipients", id: row.id, recipients: "a@gmail.com, B@gmail.com a@gmail.com" });
  assert.deepEqual(stored(row.id).recipients, ["a@gmail.com", "b@gmail.com"]);
  // Lima alamat Gmail sekaligus, dipisah koma (seperti diketik di aplikasi).
  await call(OWNER, { action: "recipients", id: row.id, recipients: "satu@gmail.com, dua@gmail.com,tiga@gmail.com , Empat@Gmail.com,lima@gmail.com" });
  assert.deepEqual(stored(row.id).recipients, ["satu@gmail.com", "dua@gmail.com", "tiga@gmail.com", "empat@gmail.com", "lima@gmail.com"]);
  await act(CHECK, row, "approve");
  assert.equal(stored(row.id).status, "awaiting_acc");
  await act(OWNER, row, "approve");
  assert.equal(stored(row.id).status, "approved");
  stored(row.id).status = "done";
  await call(CHECK, { action: "recipients", id: row.id, recipients: "c@gmail.com" });
  assert.equal(stored(row.id).status, "awaiting_acc");
  assert.equal(stored(row.id).acc.owner, undefined);
  assert.ok(stored(row.id).acc.piocheck);
});

test("L1: PioCheck cannot undo a version the Owner already ratified without the Owner deciding", async () => {
  reset();
  const row = seed("plmateri", { recipients: ["a@gmail.com"] });
  await act(OWNER, row, "approve");
  const result = await act(CHECK, row, "reject");
  assert.equal(result.payload.item.status, "ditahan_owner");
  assert.equal(result.payload.item.hold.type, "konflik");
});

const quote = price => "| Item | Jumlah | Harga satuan | Subtotal |\n|---|---|---|---|\n| SSD 512 GB | 2 | " + price + " | x |\n| **Total** |  |  | y |";

test("A1: a quotation is enough with PioCheck until item, quantity, or price changes", async () => {
  assert.equal(rules.approvalPolicy({ kind: "pgquo", version: 1, result: { content: quote("Rp 500.000") } }).need, "any");
  assert.equal(rules.approvalPolicy({ kind: "pgquo", version: 2, result: { baseline: quote("Rp 500.000"), content: "Perbaikan salam.\n" + quote("500000") } }).need, "any");
  assert.equal(rules.approvalPolicy({ kind: "pgquo", version: 3, result: { baseline: quote("Rp 500.000"), content: quote("Rp 450.000") } }).need, "owner");
  assert.equal(rules.approvalPolicy({ kind: "pgquo", version: 2, result: { content: "tanpa tabel" } }).need, "owner");
  reset();
  const row = seed("pgquo", { version: 2, result: { baseline: quote("Rp 500.000"), content: quote("Rp 450.000") } });
  assert.equal((await act(CHECK, row, "approve")).statusCode, 403);
  assert.equal((await act(OWNER, row, "approve")).statusCode, 200);
  const created = await call(CHECK, { action: "create", kind: "pgquo", title: "Quotation SSD", brief: "2 SSD" });
  assert.equal(created.statusCode, 201);
  assert.equal(db.piobot_tickets.at(-1).agent, "piosales");
});

test("A7: an approved brief is forwarded to PSMedia once", async () => {
  reset();
  const row = seed("psdraft");
  const done = await act(CHECK, row, "approve");
  assert.match(done.payload.message, /PSMedia/);
  const next = db.piobot_tickets.filter(t => t.kind === "psmedia");
  assert.equal(next.length, 1);
  assert.equal(next[0].request.source_ticket, row.id);
  assert.equal(next[0].request.source_version, 1);
  assert.equal((await call(OWNER, { action: "forward", id: row.id })).statusCode, 409);
  const list = await call(OWNER, null);
  assert.equal(list.payload.items.find(t => t.id === row.id).forwarded, true);
});

test("before the database migration the Owner-only rules still hold and nothing new is written", async () => {
  reset();
  const bare = kind => { const row = seed(kind); for (const k of ["version", "acc", "recipients", "hold"]) delete row[k]; return row; };
  const plan = bare("pspost"), material = bare("plmateri"), media = bare("psmedia");
  assert.equal((await call(CHECK, { action: "approve", id: plan.id })).statusCode, 403);
  assert.equal((await call(CHECK, { action: "approve", id: material.id })).statusCode, 403);
  assert.equal((await call(CHECK, { action: "revise", id: media.id, note: "x" })).statusCode, 503);
  assert.equal((await call(OWNER, { action: "revise", id: media.id, note: "x" })).statusCode, 200);
  assert.equal("acc" in stored(media.id), false);
  assert.equal((await call(OWNER, { action: "approve", id: material.id })).statusCode, 200);
});

test("J1: the daily report closes at 21.00 WIB and hides Urgent chats from PioCheck", async () => {
  const now = new Date("2026-12-04T15:00:00.000Z"); // 22.00 WIB
  assert.equal(new Date(lastClose(now)).toISOString(), "2026-12-04T14:00:00.000Z");
  assert.equal(new Date(lastClose(new Date("2026-12-04T13:00:00.000Z"))).toISOString(), "2026-12-03T14:00:00.000Z");
  const input = {
    now,
    tickets: [{ id: "t1", kind: "psdraft", title: "Brief A", status: "awaiting_acc", updated_at: "2026-12-04T05:00:00.000Z" }],
    events: [{ ticket_id: "t1", actor: "n8n", action: "report:awaiting_acc", created_at: "2026-12-04T05:00:00.000Z" }, { ticket_id: "t1", actor: "piocheck", action: "tahan:usulan", note: "ganti", created_at: "2026-12-04T06:00:00.000Z" }],
    complaints: [{ priority: "urgent", created_at: "2026-12-04T04:00:00.000Z" }, { priority: "low", created_at: "2026-12-04T04:00:00.000Z" }]
  };
  const owner = dailyReport({ ...input, role: "owner" }), staff = dailyReport({ ...input, role: "staff" });
  assert.equal(owner.reports[0].id, "2026-12-04");
  assert.deepEqual(owner.reports[0].drafted, ["Brief A"]);
  assert.equal(owner.reports[0].decisions[0].actor, "piocheck");
  assert.equal(owner.reports[0].complaints.total, 2);
  assert.equal(staff.reports[0].complaints.total, 1);
  assert.equal(owner.waiting[0].hours, 10);
  reset();
  const res = await call(CHECK, null, "/api/tickets?report=harian");
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.reports.length, 7);
});

test("J1: the daily report lists PioBot, 3 heads and 9 staff and flags who did not work", () => {
  const at = "2026-12-04T05:00:00.000Z";
  const out = dailyReport({
    now: new Date("2026-12-04T15:00:00.000Z"), days: 1, complaints: [],
    tickets: [
      { id: "q1", kind: "pgquo", title: "Quotation laptop Bu Rina", status: "done", created_by: "kantor-3d", request: { kepala: "piosales" }, created_at: at },
      { id: "m1", kind: "plmateri", title: "Materi AI UMKM", status: "awaiting_acc", created_by: "autopilot", request: {}, created_at: at },
      { id: "x1", kind: "psdraft", title: "Brief tanpa kepala", status: "awaiting_acc", created_by: "kantor-3d", request: {}, created_at: at }
    ],
    events: [
      { ticket_id: "q1", actor: "piocheck", action: "acc:approve", created_at: at },
      { ticket_id: "m1", actor: "autopilot", action: "create", created_at: at },
      { ticket_id: "m1", actor: "n8n", action: "report:awaiting_acc", created_at: at }
    ],
    activity: [
      { agent: "piobot", action: "tugas", peer: "pengguna", title: "Cari laptop", created_at: at },
      { agent: "piosales", action: "tugas", peer: "piobot", title: "Cari laptop", created_at: at },
      { agent: "pgask", action: "tugas", peer: "piosales", title: "Tanya spek", created_at: at },
      { agent: "pgriset", action: "laporan", peer: "piosales", title: "Riset harga", created_at: at },
      { agent: "piosales", action: "izin", peer: "piobot", title: "PGRiset pakai FB Marketplace", created_at: at },
      { agent: "piostudio", action: "teguran", peer: "piobot", title: "PSMedia tidak dilibatkan", created_at: at },
      { agent: "psmedia", action: "langsung", peer: "pengguna", title: "Bikin poster", created_at: at },
      { agent: "pspost", action: "final", title: "Lama sekali", created_at: "2026-12-02T05:00:00.000Z" }
    ]
  });
  const team = out.reports[0].team;
  const a = id => team.agents.find(x => x.id === id);
  assert.equal(out.activityReady, true);
  assert.deepEqual(team.agents.map(x => x.id), ["piobot", "piosales", "pgask", "pgriset", "pgquo", "piolearn", "plscan", "plbuild", "plnote", "piostudio", "psdraft", "psmedia", "pspost"]);
  assert.equal(a("piobot").level, "ok");
  assert.match(a("piobot").status, /1 teguran/);
  // ACC pengajuan = final untuk staf pembuat dan kepala divisinya.
  assert.deepEqual([a("pgquo").level, a("piosales").level], ["ok", "ok"]);
  assert.deepEqual(a("pgquo").final, ["Quotation laptop Bu Rina"]);
  assert.match(a("pgask").status, /tidak melapor/);
  assert.match(a("pgriset").status, /belum ada tugas yang sampai final/);
  assert.match(a("plscan").status, /Tidak ada kegiatan.*PioLearn/);
  assert.match(a("plbuild").status, /belum ada tugas yang sampai final/);
  assert.equal(a("piostudio").level, "warn");
  assert.match(a("piostudio").flags[0], /Ditegur PioBot: PSMedia tidak dilibatkan/);
  assert.match(a("psmedia").flags[0], /chat langsung tanpa lewat kepala divisi dan PioBot/);
  assert.match(a("pspost").status, /Tidak ada kegiatan/); // final hari lain tidak dihitung
  assert.deepEqual(team.izin, ["PioSales: PGRiset pakai FB Marketplace"]);
  assert.ok(team.flow.some(f => /Brief tanpa kepala.*tanpa pemeriksaan kepala divisi/.test(f)));
  // Target: tiap divisi minimal 1 tugas final.
  assert.deepEqual(team.divisions.map(d => [d.id, d.ok]), [["piosales", true], ["piolearn", false], ["piostudio", false]]);
  assert.match(team.divisions[1].text, /minimal 1/);
});

test("J1: the report says when office activity is not installed yet; agent work is called pengajuan", async () => {
  reset();
  delete db.piobot_agent_activity;
  let res = await call(OWNER, null, "/api/tickets?report=harian");
  assert.equal(res.payload.activityReady, false);
  assert.equal(res.payload.reports[0].team.agents.length, 13);
  db.piobot_agent_activity = [{ agent: "pgquo", action: "final", title: "Quotation A", created_at: new Date(Date.now() - 3600e3).toISOString() }];
  res = await call(OWNER, null, "/api/tickets?report=harian");
  assert.equal(res.payload.activityReady, true);
  delete db.piobot_agent_activity;
  res = await call(OWNER, { action: "approve", id: crypto.randomUUID() });
  assert.equal(res.statusCode, 404);
  assert.equal(res.payload.error, "Pengajuan tidak ditemukan.");
});

test("held tickets page the Owner only; Medium complaints reach PioCheck devices", async () => {
  reset();
  const webpush = require("web-push");
  const sent = [];
  webpush.sendNotification = async (subscription, payload) => { sent.push([subscription.who, JSON.parse(payload).title]); };
  db.piobot_notification_log = [];
  seed("psdraft", { status: "ditahan_owner", hold: { type: "usulan", items: [] }, updated_at: new Date().toISOString() });
  db.piobot_complaints.push({ id: "c1", code: "KLH-1", priority: "medium", status: "menunggu_admin", updated_at: new Date().toISOString(), notified_at: null });
  const reminders = require("../api/cron/reminders");
  const devices = [{ endpoint: "o", role: "owner", subscription: { who: "owner" } }, { endpoint: "p", role: "piocheck", subscription: { who: "piocheck" } }];
  await reminders.notifyTickets(devices, new Date());
  await reminders.notifyComplaints(devices, new Date("2026-12-04T05:00:00.000Z"));
  assert.deepEqual(sent.map(s => s[0]), ["owner", "piocheck"]);
  assert.match(sent[0][1], /putusan Owner/);
});
