const test = require("node:test");
const assert = require("node:assert/strict");

const { readModelStream } = require("../api/chat");
const { systemPrompt } = require("../api/_lib/persona");

function sse(events, { split = 7 } = {}) {
  const text = events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  const bytes = new TextEncoder().encode(text);
  // Pecah di posisi acak-tetap supaya baris SSE terpotong di tengah, seperti jaringan sungguhan.
  const chunks = [];
  for (let i = 0; i < bytes.length; i += split) chunks.push(bytes.slice(i, i + split));
  return { body: (async function* () { yield* chunks; })() };
}

test("assembles a tool_use block from streamed input_json_delta", async () => {
  const streamed = [];
  const message = await readModelStream(sse([
    { type: "message_start", message: { content: [] } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Aku cek dulu." } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "search_market_prices", input: {} } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"query\":\"Think" } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "Pad T480\"}" } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
    { type: "message_stop" }
  ]), text => streamed.push(text));

  assert.deepEqual(message.content, [
    { type: "text", text: "Aku cek dulu." },
    { type: "tool_use", id: "toolu_1", name: "search_market_prices", input: { query: "ThinkPad T480" } }
  ]);
  assert.deepEqual(streamed, ["Aku cek dulu."]);
});

test("keeps thinking blocks with their signature for the next tool turn", async () => {
  const message = await readModelStream(sse([
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Perlu kalender." } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_2", name: "get_calendar_events", input: {} } },
    { type: "content_block_stop", index: 1 },
    { type: "message_stop" }
  ]), () => {});

  assert.deepEqual(message.content[0], { type: "thinking", thinking: "Perlu kalender.", signature: "sig-1" });
  assert.deepEqual(message.content[1], { type: "tool_use", id: "toolu_2", name: "get_calendar_events", input: {} });
});

test("rejects a stream that ends before message_stop", async () => {
  await assert.rejects(readModelStream(sse([
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Halo" } }
  ]), () => {}), /ended early/);
});

test("system prompt carries SOUL language rules and no city names", () => {
  for (const auth of [{ role: "owner" }, { role: "staff", username: "sari" }, null]) {
    const prompt = systemPrompt(auth);
    assert.match(prompt, /"aku"/);
    assert.match(prompt, /"Anda"/);
    assert.match(prompt, /blok pengerjaan service di siang hari maksimal 2 jam/);
    assert.match(prompt, /jangan menjanjikan apa pun/);
    assert.doesNotMatch(prompt, /Surabaya|Sidoarjo/);
  }
  assert.match(systemPrompt({ role: "staff", username: "sari" }), /Dilarang membaca kalender/);
  assert.doesNotMatch(systemPrompt({ role: "owner" }), /Dilarang membaca kalender/);
});
