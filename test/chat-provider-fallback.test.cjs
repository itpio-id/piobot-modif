const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");

process.env.CHAT_API_URL = "http://9router:20128/v1/messages";
process.env.CHAT_API_KEY = "router-key-for-tests";
process.env.CHAT_MODEL = "gemini/gemini-3.8-flash";
process.env.CHAT_FALLBACK_MODEL = "gemini/gemini-3.5-flash-lite";
process.env.LUMA_API_KEY = "unused-luma-key-for-tests";

const auth = require("../api/_lib/auth");
const chatTools = require("../api/_lib/chat-tools");
auth.verifyAuth = async () => ({ role: "owner" });

const handler = require("../api/chat");

function response() {
  return Object.assign(new EventEmitter(), {
    headersSent: false,
    setHeader() {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  });
}

test("starts on Gemini 3.8 and completes the tool request on the 9Router fallback", async (t) => {
  const requestedModels = [];
  t.mock.method(chatTools, "runTool", async (name) => {
    assert.equal(name, "get_calendar_events");
    return { events: [] };
  });
  t.mock.method(global, "fetch", async (url, options) => {
    assert.equal(url, process.env.CHAT_API_URL);
    assert.equal(options.headers.Authorization, "Bearer router-key-for-tests");
    const payload = JSON.parse(options.body);
    requestedModels.push(payload.model);
    if (requestedModels.length === 1) throw new DOMException("Timed out", "TimeoutError");
    if (requestedModels.length === 2) {
      assert.ok(payload.tools.some(tool => tool.name === "get_calendar_events"));
      return Response.json({
        content: [{ type: "tool_use", id: "calendar-test", name: "get_calendar_events", input: {} }]
      });
    }
    assert.equal(payload.messages.at(-1).content[0].tool_use_id, "calendar-test");
    return Response.json({ content: [{ type: "text", text: "Kalender kosong." }] });
  });
  const result = response();
  await handler({
    method: "POST",
    headers: {},
    body: { messages: [{ role: "user", content: "Cek kalender hari ini." }] }
  }, result);
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.reply, "Kalender kosong.");
  assert.deepEqual(requestedModels, [
    "gemini/gemini-3.8-flash",
    "gemini/gemini-3.5-flash-lite",
    "gemini/gemini-3.5-flash-lite"
  ]);
});

