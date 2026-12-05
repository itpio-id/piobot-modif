const assert = require("node:assert/strict");
const test = require("node:test");

const chat = require("../api/chat");

const REQUEST = "Buat kerangka materi kelas AI generatif untuk pemula.";
const SCAN_REPLY = "PioLearn · PLScan\nAku butuh beberapa info dulu:\n1. Siapa pesertanya?";
const DRAFT_REPLY = "PioLearn · PLBuild\n## Ringkasan asesmen\nPemilik UMKM, pemula, 2 sesi.\n## Sesi 1\nPengenalan AI generatif.";
const names = tools => tools.map(tool => tool.name);

test("an owner's class-material request goes to PioLearn without tools, so PLScan can ask first", () => {
  const messages = [{ role: "user", content: REQUEST }];
  assert.equal(chat.pioLearnStage(messages, "owner"), "work");
  assert.deepEqual(names(chat.toolsForMessage(messages, "owner")), []);
});

test("answers to the PLScan questions stay in PioLearn without tools", () => {
  const messages = [
    { role: "user", content: REQUEST },
    { role: "assistant", content: SCAN_REPLY },
    { role: "user", content: "Pemilik UMKM, 2 sesi masing-masing 2 jam, offline." }
  ];
  assert.equal(chat.pioLearnStage(messages, "owner"), "work");
  assert.deepEqual(names(chat.toolsForMessage(messages, "owner")), []);
});

test("approving a PLBuild draft moves to saving with the ClickUp draft tools", () => {
  const messages = [
    { role: "user", content: REQUEST },
    { role: "assistant", content: DRAFT_REPLY },
    { role: "user", content: "ya" }
  ];
  assert.equal(chat.pioLearnStage(messages, "owner"), "save");
  assert.deepEqual(names(chat.toolsForMessage(messages, "owner")), ["get_clickup_lists", "prepare_content_draft"]);
  assert.equal(chat.pioLearnDraft(messages), "## Ringkasan asesmen\nPemilik UMKM, pemula, 2 sesi.\n## Sesi 1\nPengenalan AI generatif.");
});

test("a revision request after the draft goes back to PLBuild, and list choice stays in saving", () => {
  const revise = [
    { role: "user", content: REQUEST },
    { role: "assistant", content: DRAFT_REPLY },
    { role: "user", content: "tidak, karena sesi 2 harus ada praktik prompt" }
  ];
  assert.equal(chat.pioLearnStage(revise, "owner"), "work");
  const pickList = [
    ...revise.slice(0, 2),
    { role: "user", content: "ya" },
    { role: "assistant", content: "PioLearn · Simpan\nPilih list ClickUp: 1. Kelas AI 2. Konten" },
    { role: "user", content: "pakai list Kelas AI" }
  ];
  assert.equal(chat.pioLearnStage(pickList, "owner"), "save");
});

test("PioLearn is owner-only; Admin keeps the existing content-draft routing", () => {
  const messages = [{ role: "user", content: REQUEST }];
  assert.equal(chat.pioLearnStage(messages, "staff"), null);
  assert.deepEqual(names(chat.toolsForMessage(messages, "staff")), ["get_clickup_lists", "prepare_content_draft"]);
});

test("gives signed-out material requests an immediate login instruction", () => {
  const response = chat.materialAccessResponse(null, REQUEST);

  assert.equal(response.requiresLogin, true);
  assert.match(response.reply, /Login Owner/i);
});
