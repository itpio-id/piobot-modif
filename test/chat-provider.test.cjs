const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

// Otak chat web: GPT lewat 9Router (bukan Hermes), dengan Kie sebagai cadangan.
const authPath = require.resolve("../api/_lib/auth");
const realAuth = require(authPath);
require.cache[authPath].exports = { ...realAuth, verifyAuth: async () => ({ role: "owner", email: "owner@uji.local" }) };
const rateLimit = require("../api/_lib/rate-limit");
rateLimit.isLimited = async () => false;
const handler = require("../api/chat");

function sseResponse(text) {
  const events = [
    { type: "message_start", message: { content: [] } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_stop" }
  ];
  return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function fakeReqRes(body) {
  const req = { method: "POST", headers: { "x-forwarded-for": "10.9.9.8" }, body };
  const res = new EventEmitter();
  Object.assign(res, {
    statusCode: 200, headersSent: false, destroyed: false, payload: null,
    setHeader() { return res; }, getHeader() { return undefined; },
    status(code) { res.statusCode = code; return res; },
    json(value) { res.payload = value; res.headersSent = true; return res; },
    write() { res.headersSent = true; return true; }, end() { return res; }
  });
  return { req, res };
}

async function withEnv(env, fn) {
  const keys = ["PIOBOT_CHAT_URL", "PIOBOT_CHAT_KEY", "PIOBOT_CHAT_MODEL", "PIOBOT_CHAT_MODEL_HIGH", "KIE_API_KEY"];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  keys.forEach(k => delete process.env[k]);
  Object.assign(process.env, env);
  const realFetch = global.fetch;
  try { return await fn(); } finally {
    global.fetch = realFetch;
    keys.forEach(k => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
  }
}

const ask = { messages: [{ role: "user", content: "Halo, apa kabar hari ini?" }] };

test("uses GPT-5.6 Luna through 9Router by default, without Kie-only fields", () => withEnv({
  PIOBOT_CHAT_URL: "http://9router:20128/v1/messages", PIOBOT_CHAT_KEY: "kunci-9router", KIE_API_KEY: "kunci-kie"
}, async () => {
  const calls = [];
  global.fetch = async (url, options) => { calls.push({ url, body: JSON.parse(options.body), auth: options.headers.Authorization }); return sseResponse("Baik, siap bantu."); };
  const { req, res } = fakeReqRes(ask);
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.reply, "Baik, siap bantu.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://9router:20128/v1/messages");
  assert.equal(calls[0].body.model, "cx/gpt-5.6-luna");
  assert.equal(calls[0].auth, "Bearer kunci-9router");
  assert.equal("thinkingFlag" in calls[0].body, false);
  assert.doesNotMatch(calls[0].url, /hermes|8642/);
}));

test("falls back to Kie when 9Router fails before answering", () => withEnv({
  PIOBOT_CHAT_URL: "http://9router:20128/v1/messages", PIOBOT_CHAT_KEY: "kunci-9router", KIE_API_KEY: "kunci-kie"
}, async () => {
  const urls = [];
  global.fetch = async url => {
    urls.push(url);
    return url.includes("9router") ? new Response("{}", { status: 503 }) : sseResponse("Jawaban dari cadangan.");
  };
  const { req, res } = fakeReqRes(ask);
  await handler(req, res);
  assert.equal(res.payload.reply, "Jawaban dari cadangan.");
  assert.deepEqual(urls.map(u => (u.includes("9router") ? "9router" : "kie")), ["9router", "kie"]);
}));

test("without 9Router settings the chat keeps using Kie", () => withEnv({ KIE_API_KEY: "kunci-kie" }, async () => {
  const urls = [];
  global.fetch = async (url, options) => { urls.push({ url, body: JSON.parse(options.body) }); return sseResponse("Halo dari Kie."); };
  const { req, res } = fakeReqRes(ask);
  await handler(req, res);
  assert.equal(res.payload.reply, "Halo dari Kie.");
  assert.match(urls[0].url, /api\.kie\.ai/);
  assert.equal(urls[0].body.thinkingFlag, false);
}));

test("a rejected 9Router key also falls back to Kie instead of showing an error", () => withEnv({
  PIOBOT_CHAT_URL: "http://9router:20128/v1/messages", PIOBOT_CHAT_KEY: "kunci-salah", KIE_API_KEY: "kunci-kie"
}, async () => {
  global.fetch = async url => (url.includes("9router") ? new Response("{}", { status: 401 }) : sseResponse("Tetap terjawab."));
  const { req, res } = fakeReqRes(ask);
  await handler(req, res);
  assert.equal(res.payload.reply, "Tetap terjawab.");
}));

test("High mode switches to GPT-6.1 Sol", () => withEnv({
  PIOBOT_CHAT_URL: "http://9router:20128/v1/messages", PIOBOT_CHAT_KEY: "kunci-9router", KIE_API_KEY: "kunci-kie"
}, async () => {
  const models = [];
  global.fetch = async (url, options) => { models.push(JSON.parse(options.body).model); return sseResponse("Jawaban teliti."); };
  let { req, res } = fakeReqRes({ ...ask, effort: "high" });
  await handler(req, res);
  assert.equal(res.payload.reply, "Jawaban teliti.");
  ({ req, res } = fakeReqRes({ ...ask, effort: "ultra" }));
  await handler(req, res);
  assert.deepEqual(models, ["cx/gpt-6.1-sol", "cx/gpt-5.6-luna"], "nilai effort lain = mode biasa");
}));

test("the High toggle is in the chat box and sent with each message", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /id="chatHighToggle"[^>]*aria-pressed="false"/);
  assert.match(html, /effort:chatHighMode\?"high":"normal"/);
  assert.match(html, /tag\.className="bubble-model";tag\.textContent=result\.mode/, "Medium/High tampil di bawah jawaban");
  assert.doesNotMatch(html, /chatModels|showChatModel/, "nama model tidak ditampilkan di samping tombol kirim");
  assert.doesNotMatch(html, /apiStatus|"Ready"/, "tidak ada tulisan status di samping tombol kirim");
  assert.match(html, /function warnChatOffline\(text\)\{if\(chatOfflineWarned\)return;chatOfflineWarned=true;addBubble\("assistant",text\)\}/, "gangguan dikabarkan sekali di chat");
});

test("model ids become readable names", () => {
  assert.equal(handler.modelName("cx/gpt-5.6-luna"), "GPT-5.6 Luna");
  assert.equal(handler.modelName("cx/gpt-6.1-sol"), "GPT-6.1 Sol");
  assert.equal(handler.modelName("claude-opus-5"), "Claude Opus 5");
  assert.equal(handler.modelName(""), "Model");
});

test("each answer is marked Medium or High, and says when the Kie backup answered", () => withEnv({
  PIOBOT_CHAT_URL: "http://9router:20128/v1/messages", PIOBOT_CHAT_KEY: "kunci-9router", KIE_API_KEY: "kunci-kie"
}, async () => {
  global.fetch = async () => sseResponse("Halo.");
  let { req, res } = fakeReqRes(ask);
  await handler(req, res);
  assert.equal(res.payload.mode, "Medium");
  ({ req, res } = fakeReqRes({ ...ask, effort: "high" }));
  await handler(req, res);
  assert.equal(res.payload.mode, "High");
  global.fetch = async url => (url.includes("9router") ? new Response("{}", { status: 503 }) : sseResponse("Halo."));
  ({ req, res } = fakeReqRes(ask));
  await handler(req, res);
  assert.equal(res.payload.mode, "Medium · cadangan");
}));

test("the status check only says whether chat is ready", () => withEnv({
  PIOBOT_CHAT_URL: "http://9router:20128/v1/messages", PIOBOT_CHAT_KEY: "kunci-9router", KIE_API_KEY: "kunci-kie"
}, async () => {
  const { req, res } = fakeReqRes();
  req.method = "GET";
  await handler(req, res);
  assert.deepEqual(res.payload, { configured: true });
}));
