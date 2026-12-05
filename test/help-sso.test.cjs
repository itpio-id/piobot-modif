const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

// Login gabungan itpio.id (R3) dan chat keluhan tanpa login (R4), dengan database tiruan di memori.
process.env.INTEGRATION_SECRET = process.env.INTEGRATION_SECRET || crypto.randomBytes(32).toString("hex");
const integrations = require("../api/_lib/integrations");
const db = { piobot_owners: [], piobot_customers: [], piobot_complaints: [], piobot_complaint_messages: [], piobot_policies: [], piobot_checkers: [] };
const calls = [];

function matches(row, params) {
  for (const [key, raw] of params) {
    if (["select", "order", "limit", "on_conflict"].includes(key)) continue;
    const value = row[key];
    if (raw.startsWith("eq.")) { if (String(value) !== raw.slice(3)) return false; }
    else if (raw === "is.null") { if (value !== null && value !== undefined) return false; }
    else if (raw.startsWith("in.(")) { if (!raw.slice(4, -1).split(",").includes(String(value))) return false; }
    else if (raw.startsWith("gte.")) { if (!(String(value) >= raw.slice(4))) return false; }
  }
  return true;
}

integrations.supabaseRequest = async (path, options = {}) => {
  const [table, query = ""] = path.split("?");
  const params = [...new URLSearchParams(query)];
  const method = options.method || "GET";
  calls.push({ table, method });
  if (table === "rpc/piobot_rate_hit") return 1;
  const rows = db[table];
  if (!rows) throw Object.assign(new Error("tabel tidak ada: " + table), { status: 404 });
  if (method === "GET") {
    let found = rows.filter(row => matches(row, params));
    const order = new URLSearchParams(query).get("order") || "";
    if (/desc/.test(order)) found = found.slice().reverse();
    const limit = Number(new URLSearchParams(query).get("limit") || 0);
    return limit ? found.slice(0, limit) : found;
  }
  if (method === "POST") {
    const body = JSON.parse(options.body);
    if (table === "piobot_customers" && rows.some(row => row.username === body.username)) throw Object.assign(new Error("duplicate"), { status: 409 });
    if (table === "piobot_customers" && db.piobot_checkers.some(row => row.username === body.username)) throw Object.assign(new Error("duplicate"), { status: 409 });
    const now = new Date().toISOString();
    const row = { id: crypto.randomUUID(), created_at: now, updated_at: now, active: true, force_change: false, status: "bot", bot_failures: 0, whatsapp: null, ...body };
    if (table === "piobot_complaint_messages") row.id = rows.length + 1;
    rows.push(row);
    return [row];
  }
  if (method === "PATCH") {
    const changes = JSON.parse(options.body);
    const changed = rows.filter(row => matches(row, params));
    changed.forEach(row => Object.assign(row, changes));
    return changed;
  }
  return null;
};

const rateLimit = require("../api/_lib/rate-limit");
rateLimit.isLimited = async () => false;
const sso = require("../api/_lib/auth/itpio");
const help = require("../api/_lib/help/chat");
const chat = require("../api/chat");

function fakeReqRes(body, { method = "POST", cookie = "" } = {}) {
  const headers = { "x-forwarded-for": "10.2.3.4", cookie };
  const req = { method, headers, body, url: "/api/test" };
  const res = {
    statusCode: 200, payload: null, cookies: [],
    setHeader(name, value) { if (/set-cookie/i.test(name)) this.cookies = [].concat(value); return this; },
    getHeader(name) { return /set-cookie/i.test(name) && this.cookies.length ? this.cookies : undefined; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.payload = value; return this; }
  };
  return { req, res };
}

function cookieHeader(res) {
  return res.cookies.map(c => c.split(";")[0]).join("; ");
}

function itpioUser(user, status = 200) {
  global.fetch = async (url, options) => {
    assert.match(String(url), /^https:\/\/itpio-uji\.supabase\.co\/auth\/v1\/user$/);
    assert.equal(options.headers.Authorization, "Bearer token.itpio.member");
    return new Response(JSON.stringify(user || {}), { status });
  };
}

function reset() {
  for (const key of Object.keys(db)) db[key].length = 0;
  calls.length = 0;
  db.piobot_owners.push({ email: "owner@itpio.test", active: true });
  process.env.ITPIO_SUPABASE_URL = "https://itpio-uji.supabase.co";
  process.env.ITPIO_SUPABASE_PUBLISHABLE_KEY = "kunci-publik";
}

const confirmed = "2026-12-01T00:00:00Z";

test("itpio.id: Owner signed in with Google gets an Owner session", async () => {
  reset();
  itpioUser({ id: "u-owner", email: "Owner@itpio.test", email_confirmed_at: confirmed, app_metadata: { provider: "google", providers: ["google"] } });
  const { req, res } = fakeReqRes({ token: "token.itpio.member" });
  await sso(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.role, "owner");
  assert.match(res.cookies.join(";"), /pio_auth=/);
  assert.equal(db.piobot_customers.length, 0);
});

test("itpio.id: Owner email without Google is refused, never made a customer", async () => {
  reset();
  itpioUser({ id: "u-owner", email: "owner@itpio.test", email_confirmed_at: confirmed, app_metadata: { provider: "email", providers: ["email"] } });
  const { req, res } = fakeReqRes({ token: "token.itpio.member" });
  await sso(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(db.piobot_customers.length, 0);
  assert.equal(res.cookies.length, 0);
});

test("itpio.id: a member becomes a customer automatically, once", async () => {
  reset();
  const member = { id: "u-member", email: "budi.santoso@gmail.com", email_confirmed_at: confirmed, app_metadata: { provider: "google" }, user_metadata: { full_name: "Budi Santoso" } };
  itpioUser(member);
  let { req, res } = fakeReqRes({ token: "token.itpio.member" });
  await sso(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.role, "customer");
  assert.equal(db.piobot_customers.length, 1);
  const account = db.piobot_customers[0];
  assert.equal(account.username, "budi.santoso");
  assert.equal(account.display_name, "Budi Santoso");
  assert.equal(account.itpio_user_id, "u-member");
  assert.equal(account.whatsapp, null);
  assert.match(account.password_hash, /^sso\$/, "akun SSO tidak punya sandi yang bisa dipakai");
  ({ req, res } = fakeReqRes({ token: "token.itpio.member" }));
  await sso(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.piobot_customers.length, 1, "login kedua memakai akun yang sama");
});

test("itpio.id: a taken or reserved username gets a number suffix", async () => {
  reset();
  db.piobot_checkers.push({ username: "admin-itpio" });
  db.piobot_customers.push({ username: "budi", email: "lain@gmail.com", itpio_user_id: "u-lain", active: true });
  itpioUser({ id: "u-budi", email: "budi@yahoo.com", email_confirmed_at: confirmed });
  const { req, res } = fakeReqRes({ token: "token.itpio.member" });
  await sso(req, res);
  assert.equal(res.statusCode, 200);
  assert.match(db.piobot_customers[1].username, /^budi-\d{4}$/);
});

test("itpio.id: an unverified email, an expired token, or a missing setup never signs in", async () => {
  reset();
  itpioUser({ id: "u-x", email: "x@gmail.com", email_confirmed_at: null });
  let { req, res } = fakeReqRes({ token: "token.itpio.member" });
  await sso(req, res);
  assert.equal(res.statusCode, 401);
  itpioUser({ msg: "invalid JWT" }, 401);
  ({ req, res } = fakeReqRes({ token: "token.itpio.member" }));
  await sso(req, res);
  assert.equal(res.statusCode, 401);
  ({ req, res } = fakeReqRes({ token: "bukan token <script>" }));
  await sso(req, res);
  assert.equal(res.statusCode, 400);
  delete process.env.ITPIO_SUPABASE_URL;
  ({ req, res } = fakeReqRes({ token: "token.itpio.member" }));
  await sso(req, res);
  assert.equal(res.statusCode, 503);
  assert.equal(db.piobot_customers.length, 0);
});

test("help: refund, warranty, anger and asking for a person are recognised", () => {
  assert.ok(help.escalationReason("saya mau refund uang saya"));
  assert.equal(help.escalationReason("Laptop masih garansi kan?"), "", "pertanyaan garansi dijawab PioBot, bukan dialihkan");
  assert.ok(help.escalationReason("Saya mau klaim garansi, laptopnya mati"));
  assert.ok(help.escalationReason("dasar penipu"));
  assert.ok(help.escalationReason("bisa bicara dengan admin?"));
  assert.equal(help.escalationReason("Halo, laptop saya tidak mau menyala setelah update"), "");
  assert.equal(help.normalizeWhatsapp("0812-3456-7890"), "6281234567890");
});

function withModel(answer) {
  const sent = [];
  process.env.PIOBOT_CHAT_URL = "http://9router:20128/v1/messages";
  process.env.PIOBOT_CHAT_KEY = "kunci-9router";
  delete process.env.KIE_API_KEY;
  global.fetch = async (url, options) => {
    sent.push({ url, body: JSON.parse(options.body) });
    const events = [
      { type: "message_start", message: { content: [] } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: answer } },
      { type: "content_block_stop", index: 0 },
      { type: "message_stop" }
    ];
    return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""), { status: 200 });
  };
  return sent;
}

test("help: an anonymous visitor is answered directly from the policy data, no tools, not via Hermes", async () => {
  reset();
  db.piobot_policies.push({ topic: "Jam buka", content: "Senin sampai Sabtu 09.00-17.00 WIB.", valid_from: "2026-12-01" });
  const sent = withModel("Halo! Kami buka Senin sampai Sabtu 09.00-17.00 WIB.");
  const { req, res } = fakeReqRes({ message: "Jam buka toko kapan ya?", name: "Sari", service: "Service laptop" });
  await help(req, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.payload));
  assert.match(res.payload.reply, /Senin sampai Sabtu/);
  assert.match(res.payload.ticket.code, /^KLH-\d{4}-[A-Z0-9]{4}$/);
  assert.equal(res.payload.ticket.status, "bot");
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].url, /hermes|8642/);
  assert.equal("tools" in sent[0].body, false);
  assert.match(sent[0].body.system, /Senin sampai Sabtu 09\.00-17\.00/);
  assert.match(res.cookies.join(";"), /pio_help=.*HttpOnly/);
  assert.equal(db.piobot_complaints[0].visitor_key.length, 64, "hanya hash cookie yang disimpan");
  assert.deepEqual(db.piobot_complaint_messages.map(m => m.role), ["pelanggan", "piobot"]);
});

test("help: a topic outside the policy data is handed to Admin and the WhatsApp number is asked then", async () => {
  reset();
  withModel("[ALIHKAN]");
  let { req, res } = fakeReqRes({ message: "Berapa biaya ganti layar laptop Asus?" });
  await help(req, res);
  assert.equal(res.payload.ticket.status, "menunggu_admin");
  assert.match(res.payload.reply, /nomor WhatsApp/);
  assert.doesNotMatch(res.payload.reply, /\[ALIHKAN\]/);
  assert.ok(db.piobot_complaints[0].escalated_at);
  // Pesan berikutnya berisi nomor: dicatat, dan model TIDAK dipanggil lagi selama dialihkan.
  const cookie = cookieHeader(res);
  const sent = withModel("tidak boleh terpanggil");
  ({ req, res } = fakeReqRes({ message: "0812 3456 7890" }, { cookie }));
  await help(req, res);
  assert.equal(sent.length, 0);
  assert.equal(db.piobot_complaints.length, 1, "pesan lanjutan masuk ke tiket yang sama");
  assert.equal(db.piobot_complaints[0].whatsapp, "6281234567890");
  assert.match(res.payload.reply, /sudah kami catat/);
});

test("help: refund requests skip the model entirely", async () => {
  reset();
  const sent = withModel("tidak boleh terpanggil");
  const { req, res } = fakeReqRes({ message: "Saya minta refund, servisnya tidak beres" });
  await help(req, res);
  assert.equal(sent.length, 0);
  assert.equal(res.payload.ticket.status, "menunggu_admin");
  assert.equal(db.piobot_complaints[0].escalation_reason, "minta refund / retur");
  assert.equal(db.piobot_complaints[0].priority, "hard");
});

test("help: two failed model answers hand the ticket to Admin", async () => {
  reset();
  process.env.PIOBOT_CHAT_URL = "http://9router:20128/v1/messages";
  process.env.PIOBOT_CHAT_KEY = "kunci";
  global.fetch = async () => new Response("{}", { status: 503 });
  let { req, res } = fakeReqRes({ message: "Halo, laptop saya mati total" });
  await help(req, res);
  assert.equal(res.statusCode, 503);
  const cookie = cookieHeader(res);
  ({ req, res } = fakeReqRes({ message: "Halo? masih ada?" }, { cookie }));
  await help(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.ticket.status, "menunggu_admin");
});

test("help: visitors only ever see their own ticket", async () => {
  reset();
  withModel("Baik, aku bantu.");
  let { req, res } = fakeReqRes({ message: "Halo dari pengunjung A" });
  await help(req, res);
  ({ req, res } = fakeReqRes({}, { method: "GET" }));
  await help(req, res);
  assert.equal(res.payload.ticket, null, "pengunjung lain (tanpa cookie A) tidak melihat tiket A");
});

test("help: without policy data the prompt says so, so PioBot cannot invent answers", () => {
  const prompt = help.systemPrompt([], { code: "KLH-2612-ABCD" });
  assert.match(prompt, /Belum ada data kebijakan/);
  assert.match(prompt, /\[ALIHKAN\]/);
  assert.equal(typeof chat.chatProviders, "function");
});
