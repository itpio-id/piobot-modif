const test = require("node:test");
const assert = require("node:assert/strict");

const { roleGuidance } = require("../api/chat");

test("frames an owner turn as Bos Pio and asks for an explicit decision", () => {
  const note = roleGuidance({ role: "owner" });

  assert.match(note, /Bos Pio/);
  assert.match(note, /Silakan berikan jawaban: “ya” atau “tidak, karena …”/);
});

test("greets a PioChecker by username", () => {
  assert.match(roleGuidance({ role: "staff", username: "rina" }), /@rina/);
});

test("customers get the public persona and only public price research", () => {
  const { systemPrompt } = require("../api/_lib/persona");
  const { toolsForMessage } = require("../api/chat");
  const prompt = systemPrompt({ role: "customer", username: "budi.s", display_name: "Budi" });
  assert.match(prompt, /melayani pelanggan ITPIO/);
  assert.match(prompt, /Kak Budi/);
  assert.doesNotMatch(prompt, /pemilik akun; kalender/);
  const asks = text => toolsForMessage([{ role: "user", content: text }], "customer").map(tool => tool.name);
  assert.deepEqual(asks("cek harga ThinkPad T480 di Shopee"), ["search_market_prices"]);
  assert.deepEqual(asks("jadwalkan service besok jam 10 di kalender"), []);
  assert.deepEqual(asks("ubah markup laptop jadi 20%"), []);
});
