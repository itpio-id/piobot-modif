const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");

function setup(userAgent = "Windows") {
  const made = [];
  class Recognition { constructor() { made.push(this); } start() {} stop() { this.onend(); } abort() { this.onend(); } }
  const window = { SpeechRecognition: Recognition };
  vm.runInNewContext(fs.readFileSync(path.join(root, "assets/chat-voice.js"), "utf8"), { window, navigator: { userAgent }, setTimeout, clearTimeout });
  const texts = [], ends = [];
  const voice = window.PioVoice.create({ onText: t => texts.push(t), onEnd: e => ends.push({ ...e }) });
  return { voice, made, texts, ends, window };
}
const heard = (...words) => ({ results: words.map(transcript => [{ transcript }]) });

test("the site allows its own microphone", () => {
  assert.match(fs.readFileSync(path.join(root, "vercel.json"), "utf8"), /microphone=\(self\)/);
});

test("listens in Indonesian and stops by itself after silence", async () => {
  const { voice, made, texts, ends } = setup();
  voice.start(); voice.start();
  assert.equal(made.length, 1);
  assert.equal(made[0].lang, "id-ID");
  made[0].onresult(heard("cek jadwal ", " besok"));
  assert.deepEqual(texts, ["cek jadwal besok"]);
  await new Promise(resolve => setTimeout(resolve, 2400));
  assert.deepEqual(ends, [{ text: "cek jadwal besok", manual: false, error: "" }]);
  assert.equal(voice.listening, false);
});

test("reports manual stop, silence and denied permission; cancel stays quiet", () => {
  const { voice, made, ends } = setup("Android");
  voice.start(); assert.equal(made[0].continuous, false);
  made[0].onresult(heard("halo")); voice.stop();
  assert.equal(ends[0].manual, true);
  voice.start(); made[1].onend(); assert.match(ends[1].error, /tidak terdengar/);
  voice.start(); made[2].onerror({ error: "not-allowed" }); made[2].onend(); assert.match(ends[2].error, /Izin mikrofon/);
  voice.start(); made[3].onresult(heard("x")); voice.cancel(); assert.equal(ends.length, 3);
});

test("returns null where the browser has no speech recognition", () => {
  const { window } = setup(); delete window.SpeechRecognition;
  assert.equal(window.PioVoice.create({}), null);
});
