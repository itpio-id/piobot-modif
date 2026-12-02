const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

// Sesi Owner palsu dan tool palsu, supaya alur PioLearn bisa diuji tanpa Supabase, Google, ClickUp, atau Kie.
const authPath = require.resolve("../api/_lib/auth");
const realAuth = require(authPath);
require.cache[authPath].exports = { ...realAuth, verifyAuth: async () => ({ role: "owner", email: "owner@uji.local" }) };
const chatTools = require("../api/_lib/chat-tools");
const toolCalls = [];
chatTools.runTool = async (name, input, context) => {
  toolCalls.push({ name, input, draftContent: context.draftContent });
  if (name === "prepare_content_draft") {
    context.pendingActions.push({ type: "content.create", payload: { title: input.title, content: input.content || context.draftContent, listId: input.listId } });
    return { prepared: true };
  }
  return { lists: [{ id: "L1", name: "Kelas AI" }] };
};
const handler = require("../api/chat");

function sseEvents(text) {
  return [
    { type: "message_start", message: { content: [] } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_stop" }
  ].map(event => `data: ${JSON.stringify(event)}\n\n`);
}

function sseResponse(text) {
  return new Response(sseEvents(text).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function fakeReqRes(messages) {
  const req = { method: "POST", headers: { "x-forwarded-for": "10.9.9.8", accept: "application/x-ndjson" }, body: { messages } };
  const res = new EventEmitter();
  Object.assign(res, {
    statusCode: 200, headersSent: false, destroyed: false, payload: null, chunks: [],
    setHeader() { return res; }, getHeader() { return undefined; },
    status(code) { res.statusCode = code; return res; },
    json(value) { res.payload = value; res.headersSent = true; return res; },
    write(chunk) { res.headersSent = true; res.chunks.push(String(chunk)); return true; },
    end() { return res; }
  });
  return { req, res };
}

const events = res => res.chunks.join("").split("\n").filter(Boolean).map(line => JSON.parse(line));

async function withFetch(fake, run) {
  const realFetch = global.fetch;
  global.fetch = fake;
  try { return await run(); } finally { global.fetch = realFetch; }
}

test("a material request is delegated to PioLearn in one streamed call with no tool contract", async () => {
  process.env.KIE_API_KEY = "uji";
  const sent = [];
  const reply = "PioLearn · PLScan\nSebelum PLBuild menyusun materi, aku perlu tahu:\n1. Siapa pesertanya?";
  const { req, res } = fakeReqRes([{ role: "user", content: "Buat kerangka materi kelas AI generatif untuk pemula." }]);
  await withFetch(async (url, options) => { sent.push(JSON.parse(options.body)); return sseResponse(reply); }, () => handler(req, res));

  const stream = events(res);
  assert.equal(sent.length, 1, "PLScan must be a single model call");
  assert.match(sent[0].system, /Mode PioLearn aktif/);
  assert.doesNotMatch(sent[0].system, /"tool": "<nama tool>"/);
  assert.ok(stream.some(event => event.type === "progress" && /PioLearn/.test(event.text)));
  assert.ok(stream.some(event => event.type === "delta" && /PLScan/.test(event.text)), "the reply streams to the screen");
  assert.equal(stream.find(event => event.type === "result").reply, reply);
});

test("saving an approved draft reuses the PLBuild text instead of asking the model to rewrite it", async () => {
  toolCalls.length = 0;
  const draft = "PioLearn · PLBuild\n## Sesi 1\nPengenalan AI generatif.\n## Sesi 2\nPraktik prompt.";
  const replies = [
    '{"tool":"prepare_content_draft","input":{"title":"Kelas AI generatif untuk pemula","listId":"L1"}}',
    "PioLearn · Simpan\nDraf siap disimpan ke list Kelas AI."
  ];
  const sent = [];
  const { req, res } = fakeReqRes([
    { role: "user", content: "Buat kerangka materi kelas AI generatif untuk pemula." },
    { role: "assistant", content: draft },
    { role: "user", content: "ya, simpan ke list Kelas AI" }
  ]);
  await withFetch(async (url, options) => { sent.push(JSON.parse(options.body)); return sseResponse(replies.shift()); }, () => handler(req, res));

  const result = events(res).find(event => event.type === "result");
  assert.match(sent[0].system, /Mode PioLearn · Simpan/);
  assert.equal(toolCalls[0].name, "prepare_content_draft");
  assert.equal(result.actions[0].payload.content, "## Sesi 1\nPengenalan AI generatif.\n## Sesi 2\nPraktik prompt.");
});

test("a long PLBuild draft in the history is accepted", async () => {
  const draft = "PioLearn · PLBuild\n" + "Materi sesi. ".repeat(600);
  const { req, res } = fakeReqRes([
    { role: "user", content: "Buat materi kelas AI untuk UMKM." },
    { role: "assistant", content: draft },
    { role: "user", content: "tidak, karena perlu latihan tambahan" }
  ]);
  await withFetch(async () => sseResponse("PioLearn · PLBuild\nDraf revisi."), () => handler(req, res));
  assert.equal(res.payload, null, "must not be rejected as too long");
  assert.match(events(res).find(event => event.type === "result").reply, /Draf revisi/);
});

test("when time runs out mid-stream, the text already shown is kept instead of an error", async () => {
  const { req, res } = fakeReqRes([{ role: "user", content: "Buat materi kelas AI untuk UMKM, 2 sesi, peserta pemula." }]);
  const encoder = new TextEncoder();
  const fake = async () => new Response(new ReadableStream({
    start(controller) {
      sseEvents("PioLearn · PLBuild\n## Sesi 1").slice(0, 3).forEach(chunk => controller.enqueue(encoder.encode(chunk)));
      setTimeout(() => controller.error(new DOMException("waktu habis", "TimeoutError")), 5);
    }
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
  await withFetch(fake, () => handler(req, res));

  const stream = events(res);
  assert.equal(stream.some(event => event.type === "error"), false);
  const result = stream.find(event => event.type === "result");
  assert.match(result.reply, /^PioLearn · PLBuild\n## Sesi 1/);
  assert.match(result.reply, /terpotong/);
});
