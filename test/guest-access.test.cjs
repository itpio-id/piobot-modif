const assert = require("node:assert/strict");
const test = require("node:test");

const { parseGuest, normalizeWhatsapp } = require("../api/_lib/auth/guest");
const { buildPioBotLumagenQuery } = require("../api/_lib/lumagen");

const valid = { name: "Rina", email: "Rina@Example.com", whatsapp: "0812-3456-7890", service: "Servis laptop/PC", complaint: "Laptop mati total" };

test("normalizes Indonesian WhatsApp numbers to 62 format", () => {
  assert.equal(normalizeWhatsapp("0812 3456 7890"), "6281234567890");
  assert.equal(normalizeWhatsapp("+62 812-3456-7890"), "6281234567890");
  assert.equal(normalizeWhatsapp("81234567890"), "6281234567890");
  assert.equal(normalizeWhatsapp("12345"), "");
});

test("accepts a complete guest and lowercases the email", () => {
  const { lead, error } = parseGuest(valid);
  assert.equal(error, undefined);
  assert.equal(lead.email, "rina@example.com");
  assert.equal(lead.whatsapp, "6281234567890");
  assert.equal(lead.source, "pioassist");
});

test("rejects a guest missing required contact data", () => {
  assert.match(parseGuest({ ...valid, email: "bukan-email" }).error, /email/i);
  assert.match(parseGuest({ ...valid, whatsapp: "" }).error, /WhatsApp/);
  assert.match(parseGuest({ ...valid, service: "Hack" }).error, /layanan/);
  assert.match(parseGuest({ ...valid, name: "R" }).error, /nama/);
});

test("greets a guest by name in the Lumagen query", () => {
  assert.match(buildPioBotLumagenQuery("Halo", { role: "guest", username: "Rina" }), /Kak Rina/);
});
