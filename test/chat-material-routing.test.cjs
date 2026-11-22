const assert = require("node:assert/strict");
const test = require("node:test");

const chat = require("../api/chat");

test("routes a generic class-material request to the authorized draft tools", () => {
  const tools = chat.toolsForMessage([
    { role: "user", content: "Buat kerangka materi kelas AI generatif untuk pemula." }
  ], "owner");

  assert.deepEqual(tools.map(tool => tool.name), ["get_clickup_lists", "prepare_content_draft"]);
});

test("gives signed-out material requests an immediate login instruction", () => {
  const response = chat.materialAccessResponse(null, "Buat kerangka materi kelas AI generatif untuk pemula.");

  assert.equal(response.requiresLogin, true);
  assert.match(response.reply, /Login Owner/i);
});
