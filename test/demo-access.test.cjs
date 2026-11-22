const assert = require("node:assert/strict");
const test = require("node:test");

const { demoSession } = require("../api/_lib/auth");

test("creates an ephemeral demo identity using the fixed demo username", () => {
  assert.deepEqual(demoSession("demo"), { role: "demo", username: "demo" });
  assert.equal(demoSession("owner"), null);
});
