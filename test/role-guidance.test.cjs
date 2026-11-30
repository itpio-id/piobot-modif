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
