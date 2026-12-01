const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "vercel.json"), "utf8"));

test("every element the page script looks up by id exists in the markup", () => {
  // Satu qs("#x") yang null menghentikan seluruh skrip, termasuk form login dan chat.
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  const used = new Set([...html.matchAll(/qs\("#([A-Za-z0-9_-]+)"\)/g)].map(match => match[1]));
  assert.deepEqual([...used].filter(id => !ids.has(id)), []);
});

test("/bantuan serves the app with the customer sign-up form", () => {
  const rewrites = vercel.rewrites.filter(rule => rule.source.startsWith("/bantuan"));
  assert.deepEqual(rewrites.map(rule => rule.destination), ["/index.html", "/index.html"]);
  assert.match(html, /id="customerRegisterForm"/);
  assert.match(html, /action:"register"/);
  for (const field of ["registerName", "registerWhatsapp", "registerEmail", "registerUsername", "registerPassword", "registerComplaint"]) {
    assert.match(html, new RegExp(`id="${field}"[^>]*required`));
  }
  assert.match(html, /src="\/assets\/logo\.png"/);
});
