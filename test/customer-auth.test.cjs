const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.INTEGRATION_SECRET = process.env.INTEGRATION_SECRET || crypto.randomBytes(32).toString("base64url");
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

// Supabase palsu di memori: tabel PioChecker dan pelanggan dengan aturan username bersama.
const integrations = require("../api/_lib/integrations");
const db = { checkers: new Map(), customers: new Map() };
let clock = 0;
const stamp = () => new Date(Date.UTC(2026, 11, 1, 0, 0, clock++)).toISOString();
integrations.supabaseRequest = async (path, options = {}) => {
  const [table, query = ""] = path.split("?");
  const params = new URLSearchParams(query);
  const username = (params.get("username") || "").replace(/^eq\./, "");
  const store = table === "piobot_checkers" ? db.checkers : table === "piobot_customers" ? db.customers : null;
  if (!store) throw Object.assign(new Error("tabel tidak dikenal " + table), { status: 404 });
  const method = options.method || "GET";
  if (method === "GET") return store.has(username) ? [{ ...store.get(username) }] : [];
  if (method === "POST") {
    const row = JSON.parse(options.body);
    if (db.checkers.has(row.username) || db.customers.has(row.username) ||
        [...db.customers.values()].some(other => other.whatsapp === row.whatsapp)) {
      throw Object.assign(new Error("duplicate key"), { status: 409 });
    }
    const saved = { active: true, force_change: false, ...row, updated_at: stamp() };
    store.set(row.username, saved);
    return [{ ...saved }];
  }
  if (method === "PATCH") {
    const current = store.get(username);
    const revision = (params.get("updated_at") || "").replace(/^eq\./, "");
    if (!current || (revision && revision !== current.updated_at)) return [];
    Object.assign(current, JSON.parse(options.body), { updated_at: stamp() });
    return [{ ...current }];
  }
  throw new Error("method " + method);
};

const handler = require("../api/_lib/auth/staff");
const { verifyAuth } = require("../api/_lib/auth");
const sessionHandler = require("../api/_lib/auth/session");

let ipCounter = 0;
async function call(body, cookie, ip) {
  const req = { method: "POST", body, headers: { "x-forwarded-for": ip || `10.1.0.${++ipCounter}`, cookie: cookie || "" } };
  const res = {
    statusCode: 200, body: null, headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    getHeader(name) { return this.headers[name.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
  await handler(req, res);
  const setCookie = [].concat(res.headers["set-cookie"] || []).find(value => value.startsWith("pio_auth="));
  return { status: res.statusCode, body: res.body, cookie: setCookie ? setCookie.split(";")[0] : null };
}

const customer = { action: "register", username: "budi.s", displayName: "Budi Santoso", whatsapp: "0812-3456-7890", email: "Budi@Contoh.id", password: "sandi-rahasia-12" };

test("registers a customer, signs them in, and logs them back in by username", async () => {
  const registered = await call(customer);
  assert.equal(registered.status, 200);
  assert.deepEqual(registered.body, { ok: true, role: "customer", mustChangePassword: false });
  const stored = db.customers.get("budi.s");
  assert.equal(stored.whatsapp, "6281234567890");
  assert.equal(stored.email, "budi@contoh.id");
  assert.match(stored.password_hash, /^pbkdf2\$/);

  const auth = await verifyAuth({ headers: { cookie: registered.cookie } });
  assert.equal(auth.role, "customer");
  assert.equal(auth.display_name, "Budi Santoso");

  const login = await call({ action: "login", username: "budi.s", password: "sandi-rahasia-12" });
  assert.equal(login.status, 200);
  assert.equal(login.body.role, "customer");
});

test("a PioChecker username logs in as staff", async () => {
  db.checkers.set("sari", { username: "sari", display_name: "Sari", password_hash: db.customers.get("budi.s").password_hash, active: true, force_change: false, updated_at: stamp() });
  const login = await call({ action: "login", username: "sari", password: "sandi-rahasia-12" });
  assert.equal(login.status, 200);
  assert.equal(login.body.role, "staff");
});

test("unknown username and wrong password give the identical message", async () => {
  const unknown = await call({ action: "login", username: "tidak.ada", password: "apa-saja-123456" });
  const wrong = await call({ action: "login", username: "budi.s", password: "salah-sandi-1234" });
  assert.equal(unknown.status, 401);
  assert.deepEqual(unknown.body, wrong.body);
  assert.equal(unknown.cookie, null);
});

test("customers cannot take a PioChecker username, a reserved name, or a used WhatsApp number", async () => {
  assert.equal((await call({ ...customer, username: "sari", whatsapp: "081299990000" })).status, 409);
  assert.equal((await call({ ...customer, username: "admin", whatsapp: "081299990001" })).status, 400);
  assert.equal((await call({ ...customer, username: "budi.lain", whatsapp: "+62 812 3456 7890" })).status, 409);
});

test("rejects invalid registration fields", async () => {
  assert.equal((await call({ ...customer, username: "andi", whatsapp: "12345" })).status, 400);
  assert.equal((await call({ ...customer, username: "andi", email: "bukan-email" })).status, 400);
  assert.equal((await call({ ...customer, username: "andi", password: "pendek" })).status, 400);
  assert.equal((await call({ ...customer, username: "andi", displayName: " " })).status, 400);
});

test("login attempts stay limited per IP", async () => {
  let last;
  for (let i = 0; i < 9; i += 1) last = await call({ action: "login", username: "budi.s", password: "salah-sandi-1234" }, "", "10.9.9.9");
  assert.equal(last.status, 429);
});

test("a PioChecker resets a customer's password and the old session stops working", async () => {
  const oldLogin = await call({ action: "login", username: "budi.s", password: "sandi-rahasia-12" });
  const staff = await call({ action: "login", username: "sari", password: "sandi-rahasia-12" });
  const reset = await call({ action: "customer-reset", username: "budi.s" }, staff.cookie);
  assert.equal(reset.status, 200);
  assert.equal(typeof reset.body.activationCode, "string");
  assert.equal(await verifyAuth({ headers: { cookie: oldLogin.cookie } }), null);

  const temp = await call({ action: "login", username: "budi.s", password: reset.body.activationCode });
  assert.equal(temp.body.mustChangePassword, true);
  const changed = await call({ action: "change-password", newPassword: "sandi-baru-yang-panjang" }, temp.cookie);
  assert.equal(changed.status, 200);
  assert.equal(changed.body.mustChangePassword, false);
});

test("a customer cannot reset other customers or manage PioCheckers", async () => {
  const login = await call({ action: "login", username: "budi.s", password: "sandi-baru-yang-panjang" });
  assert.equal((await call({ action: "customer-reset", username: "budi.s" }, login.cookie)).status, 403);
  assert.equal((await call({ action: "create", username: "baru", displayName: "Baru" }, login.cookie)).status, 403);
});

test("session endpoint reports the customer's name", async () => {
  const login = await call({ action: "login", username: "budi.s", password: "sandi-baru-yang-panjang" });
  const res = { statusCode: 200, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
  await sessionHandler({ method: "GET", headers: { cookie: login.cookie } }, res);
  assert.equal(res.body.role, "customer");
  assert.equal(res.body.username, "budi.s");
  assert.equal(res.body.displayName, "Budi Santoso");
});
