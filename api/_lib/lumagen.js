const DEFAULT_URL = "https://luma-api-dev.aicreatorlabs.id/v1/chat/completions";
const DEFAULT_AGENT = "acl.agent";

function providerError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function normalizeInteractionId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 400 ? value : null;
}

function buildPioBotLumagenQuery(message, auth) {
  const salutation = auth?.role === "owner" ? "Bos Pio" : auth?.role === "staff" ? `@${auth.username || "PioChecker"}` : auth?.role === "demo" ? "Demo" : auth?.role === "guest" ? `Kak ${String(auth.username || "").slice(0, 60)}`.trim() : "Pengguna";
  return [
    "Nama tampilanmu PioBot.agent, asisten ITPIO Workspace. Jawab sesuai konteks ITPIO.",
    `Sapa pengguna sebagai ${salutation} bila sapaan diperlukan. Gunakan Bahasa Indonesia yang jelas dan ringkas.`,
    "Jangan mengaku sudah menulis ke Calendar, Drive, ClickUp, atau PioSales. Untuk keputusan yang memerlukan persetujuan, jelaskan ringkas lalu akhiri persis dengan: Silakan berikan jawaban: “ya” atau “tidak, karena …” .",
    "Permintaan pengguna:",
    String(message || "").trim()
  ].join("\n\n");
}

async function askLumagen({ query, interactionId = null, signal, apiKey = process.env.LUMA_API_KEY, fetchImpl = fetch }) {
  if (!apiKey) throw providerError(503, "LUMAGEN_NOT_CONFIGURED", "Lumagen belum dikonfigurasi di server.");
  const response = await fetchImpl(String(process.env.LUMAGEN_API_URL || DEFAULT_URL), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({
      agent_nickname: String(process.env.LUMAGEN_AGENT_NICKNAME || DEFAULT_AGENT),
      query: String(query || "").trim(),
      interaction_id: interactionId || null
    }),
    signal: signal || AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw providerError(response.status, "LUMAGEN_UPSTREAM", "Lumagen sementara tidak dapat memproses percakapan.");
  const data = await response.json().catch(() => ({}));
  const reply = typeof data.content === "string" ? data.content.trim() : "";
  if (!reply) throw providerError(502, "LUMAGEN_INVALID_RESPONSE", "Lumagen mengirim respons yang tidak lengkap.");
  return {
    reply,
    interactionId: typeof data.interaction_id === "string" ? data.interaction_id : null,
    conversationId: typeof data.conversation_id === "string" ? data.conversation_id : null,
    references: Array.isArray(data.references) ? data.references : []
  };
}

module.exports = { askLumagen, buildPioBotLumagenQuery, normalizeInteractionId };
