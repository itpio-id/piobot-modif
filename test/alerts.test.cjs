const assert = require("node:assert/strict");
const test = require("node:test");
const alerts = require("../api/_lib/alerts");

test("alert text never carries keys, tokens, emails or phone numbers", () => {
  const text = alerts.clean("Authorization: Bearer eyJabc.def.ghi token=xyz123 sk-proj-abcdefghijk budi@contoh.id +62 812-3456-7890 https://x.id/a?key=rahasia AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
  for (const leak of ["eyJabc", "xyz123", "sk-proj", "budi@", "3456", "key=rahasia", "AbCdEfGhIj"]) assert.ok(!text.includes(leak), leak + " bocor: " + text);
});

test("repeated chat errors become one alert, then stay quiet for an hour", () => {
  alerts._reset();
  const saved = [];
  const save = async alert => saved.push(alert);
  const start = Date.parse("2026-12-11T03:00:00Z");
  const at = min => ({ now: new Date(start + min * 60_000), save });
  assert.equal(alerts.recordError("chat", "KIE_TIMEOUT", at(0)), null);
  assert.equal(alerts.recordError("chat", "KIE_TIMEOUT", at(1)), null);
  const first = alerts.recordError("chat", "KIE_TIMEOUT", at(2));
  assert.ok(first);
  assert.equal(first.source, "chat");
  assert.match(first.detail, /3 kali dalam 10 menit.*KIE_TIMEOUT/);
  for (let i = 3; i < 30; i++) assert.equal(alerts.recordError("chat", "KIE_TIMEOUT", at(i)), null, "diam selama cooldown");
  // Error yang berjauhan (lewat 10 menit) tidak dihitung bersama.
  alerts._reset();
  assert.equal(alerts.recordError("api", "TypeError", { ...at(0), where: "/tickets" }), null);
  assert.equal(alerts.recordError("api", "TypeError", { ...at(11), where: "/tickets" }), null);
  assert.equal(alerts.recordError("api", "TypeError", { ...at(22), where: "/tickets" }), null);
});

test("pending alerts go to the Owner's phone once and stay pending while no Owner phone is registered", async () => {
  const now = new Date("2026-12-11T03:00:00Z");
  const row = { id: "a1", source: "n8n", title: "n8n · Router Tiket gagal", detail: "Node: Ambil tiket. 500", hits: 4, created_at: now.toISOString(), last_at: now.toISOString() };
  const calls = [];
  const request = async (pathName, init) => { calls.push([pathName, init && init.method]); return init ? null : [row]; };
  const delivered = [];
  const deliver = async (message, { devices }) => { delivered.push({ message, devices }); return devices.length; };

  assert.equal(await alerts.notifyAlerts([{ id: "d2", role: "piocheck" }], now, { request, deliver }), 0, "PioCheck tidak menerima alert sistem");
  assert.equal(calls.length, 0);

  const sent = await alerts.notifyAlerts([{ id: "d1", role: "owner" }, { id: "d2", role: "piocheck" }], now, { request, deliver });
  assert.equal(sent, 1);
  assert.deepEqual(delivered[0].devices.map(d => d.id), ["d1"]);
  assert.equal(delivered[0].message.kind, "alert");
  assert.equal(delivered[0].message.key, "alert:a1");
  assert.match(delivered[0].message.body, /terjadi 4 kali/);
  assert.deepEqual(calls[1], ["piobot_system_alerts?id=eq.a1", "PATCH"]);

  // FCM gagal → tidak ditandai terkirim, dicoba lagi menit berikutnya.
  calls.length = 0;
  await alerts.notifyAlerts([{ id: "d1", role: "owner" }], now, { request, deliver: async () => 0 });
  assert.equal(calls.filter(c => c[1] === "PATCH").length, 0);
});

test("a missing alerts table does not break the reminder cron", async () => {
  const request = async () => { throw Object.assign(new Error("relation does not exist"), { status: 404 }); };
  assert.equal(await alerts.notifyAlerts([{ id: "d1", role: "owner" }], new Date(), { request, deliver: async () => 1 }), 0);
});
