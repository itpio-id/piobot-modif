const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

// Sesi Owner palsu dan tool palsu, supaya handler bisa diuji tanpa Supabase, Google, atau Kie.
const authPath = require.resolve("../api/_lib/auth");
const realAuth = require(authPath);
require.cache[authPath].exports = { ...realAuth, verifyAuth: async () => ({ role: "owner", email: "owner@uji.local" }) };
const chatTools = require("../api/_lib/chat-tools");
const toolCalls = [];
chatTools.runTool = async (name, input, context) => {
  toolCalls.push({ name, input });
  const result = { query: input.query, listings: [{ marketplace: "Shopee", title: "ThinkPad T480", price: 3399000, url: "https://shopee.co.id/contoh" }], sources: [{ title: "Shopee", url: "https://shopee.co.id/contoh" }] };
  context.researchResults.push(result);
  return result;
};
const handler = require("../api/chat");
const { parseToolReply } = handler;

function sseResponse(text) {
  const events = [
    { type: "message_start", message: { content: [] } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_stop" }
  ];
  const body = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function fakeReqRes(body) {
  const req = { method: "POST", headers: { "x-forwarded-for": "10.9.9.9", accept: "application/x-ndjson" }, body };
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

test("parses a JSON tool call and ignores ordinary text", () => {
  const allowed = new Set(["search_market_prices"]);
  assert.deepEqual(parseToolReply('{"tool":"search_market_prices","input":{"query":"T480"}}', allowed), { tool: "search_market_prices", input: { query: "T480" } });
  assert.deepEqual(parseToolReply('```json\n{"tool":"search_market_prices","input":{"query":"T480"}}\n```', allowed), { tool: "search_market_prices", input: { query: "T480" } });
  assert.equal(parseToolReply('{"tool":"propose_markup_update","input":{}}', allowed), null);
  assert.equal(parseToolReply("Harga T480 sekitar Rp3 juta.", allowed), null);
  assert.equal(parseToolReply("{bukan json}", allowed), null);
});

test("runs a tool through the prompt contract without sending the tools parameter", async () => {
  process.env.KIE_API_KEY = "uji";
  const sent = [];
  const replies = [
    '{"tool":"search_market_prices","input":{"query":"ThinkPad T480 i5 8/256"}}',
    "Aku cek listing Shopee: ThinkPad T480 sekitar Rp3.399.000."
  ];
  const realFetch = global.fetch;
  global.fetch = async (url, options) => {
    sent.push(JSON.parse(options.body));
    return sseResponse(replies.shift());
  };
  try {
    const { req, res } = fakeReqRes({ messages: [{ role: "user", content: "Cek harga pasar ThinkPad T480 i5 8/256 di Shopee" }] });
    await handler(req, res);
    const events = res.chunks.join("").split("\n").filter(Boolean).map(line => JSON.parse(line));
    const result = events.find(event => event.type === "result");

    assert.equal(sent.length, 2);
    for (const payload of sent) assert.equal("tools" in payload, false);
    assert.match(sent[0].system, /"tool": "<nama tool>"/);
    assert.deepEqual(toolCalls, [{ name: "search_market_prices", input: { query: "ThinkPad T480 i5 8/256" } }]);
    assert.match(sent[1].messages.at(-1).content, /^Hasil tool search_market_prices/);
    assert.equal(events.some(event => event.type === "delta" && /"tool"/.test(event.text)), false, "JSON tool call must not stream to the user");
    assert.match(result.reply, /Rp3\.399\.000/);
    assert.equal(result.sources[0].url, "https://shopee.co.id/contoh");
  } finally {
    global.fetch = realFetch;
  }
});
