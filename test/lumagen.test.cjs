const assert = require("node:assert/strict");
const test = require("node:test");

const { askLumagen, buildPioBotLumagenQuery, normalizeInteractionId } = require("../api/_lib/lumagen");

test("normalizes a Lumagen chat turn and preserves its interaction id", async () => {
  const result = await askLumagen({
    query: "Halo PioBot",
    interactionId: "previous-turn",
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://luma-api-dev.aicreatorlabs.id/v1/chat/completions");
      assert.equal(options.headers["X-API-KEY"], "test-key");
      assert.deepEqual(JSON.parse(options.body), {
        agent_nickname: "acl.agent",
        query: "Halo PioBot",
        interaction_id: "previous-turn"
      });
      return new Response(JSON.stringify({
        content: "Halo Bos Pio.", interaction_id: "next-turn", conversation_id: "conversation-1", references: [{ title: "Dokumen" }]
      }), { status: 201, headers: { "Content-Type": "application/json" } });
    }
  });

  assert.deepEqual(result, {
    reply: "Halo Bos Pio.", interactionId: "next-turn", conversationId: "conversation-1", references: [{ title: "Dokumen" }]
  });
});

test("does not expose upstream body when Lumagen rejects a request", async () => {
  await assert.rejects(
    askLumagen({
      query: "Halo", apiKey: "test-key",
      fetchImpl: async () => new Response("internal provider detail", { status: 503 })
    }),
    error => error.code === "LUMAGEN_UPSTREAM" && error.status === 503 && !error.message.includes("detail")
  );
});

test("frames an owner turn as Bos Pio and asks for an explicit decision", () => {
  const query = buildPioBotLumagenQuery("Buat jadwal kelas besok", { role: "owner" });

  assert.match(query, /Bos Pio/);
  assert.match(query, /PioBot/);
  assert.match(query, /Silakan berikan jawaban: “ya” atau “tidak, karena …”/);
  assert.match(query, /Buat jadwal kelas besok/);
});

test("accepts a bounded Lumagen interaction id from the chat client", () => {
  assert.equal(normalizeInteractionId("turn_123"), "turn_123");
  assert.equal(normalizeInteractionId("x".repeat(401)), null);
  assert.equal(normalizeInteractionId({ id: "turn" }), null);
});
