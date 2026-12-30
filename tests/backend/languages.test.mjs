import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT, readApp } from "../../tools/lib/directory.mjs";

const DIR = join(ROOT, "docs", "lang");
const read = (f) => JSON.parse(readFileSync(join(DIR, f), "utf8"));
const index = read("index.json").languages;
const app = readApp();
const html = readFileSync(join(ROOT, "docs", "index.html"), "utf8");
const digits = (s) => (s.match(/\d[\d-]{2,}\d/g) || []).map((d) => d.replace(/\D/g, "")).filter((d) => d.length > 2).sort().join();

test("every language file is listed, and every listed language has a file", () => {
  assert.deepEqual(readdirSync(DIR).sort(), ["es.json", "index.json", ...index.map((l) => l.code + ".json")].sort());
});

test("a language is public only with a date someone checked it", () => {
  for (const l of index) {
    assert.match(l.code, /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/);
    assert.equal(typeof l.show, "boolean", l.code);
    if (l.show) assert.match(l.checkedOn, /^\d{4}-\d{2}-\d{2}$/, l.code + " is public without a check date");
  }
});

for (const l of index) {
  const j = read(l.code + ".json");
  test(l.code + ": every label is there and nothing is left over", () => {
    assert.equal(j.code, l.code);
    const want = Object.keys(app.i18n.en).filter((k) => !/^kw_|^langToggle$|^privacy$/.test(k));
    assert.deepEqual(want.filter((k) => !j.ui[k]), [], "missing");
    assert.deepEqual(Object.keys(j.ui).filter((k) => !want.includes(k)), [], "unknown");
  });
  test(l.code + ": phone numbers, web addresses and blanks match the English", () => {
    const bad = [];
    const site = (s) => (s.match(/\b[\w-]+\.(org|com|gov|net)\b/g) || []).sort().join();
    for (const [en, v] of [...Object.entries(j.text), ...Object.entries(j.ui).filter(([k]) => typeof app.i18n.en[k] === "string").map(([k, v]) => [app.i18n.en[k], v])]) {
      if (typeof v !== "string" || !v.trim() || digits(en) !== digits(v) || site(en) !== site(v) || (/[<>]/.test(v) && !/[<>]/.test(en))) bad.push([en, v]);
    }
    assert.deepEqual(bad, []);
    for (const [k, f] of Object.entries(app.i18n.en)) {
      if (typeof f === "function") assert.match(j.ui[k], k === "ctrSource" ? /./ : /\{0\}/, k);
      else if (typeof f === "string") assert.doesNotMatch(j.ui[k] || "", /\{\d\}/, k);
    }
  });
  test(l.code + ": the safety and privacy text is translated as it reads today", () => {
    const missing = [];
    const walk = (v) => { if (!v || typeof v !== "object") return; if (typeof v.en === "string") { if (!j.text[v.en]) missing.push(v.en); return; } Object.values(v).forEach(walk); };
    walk(app.data.safety);
    app.i18n.en.privacy.forEach(([h, lines]) => [h, ...lines].forEach((x) => { if (x !== "ANALYTICS" && !j.text[x]) missing.push(x); }));
    assert.deepEqual(missing, []);
  });
}

test("the app itself refuses a hidden language on the live address", () => {
  assert.match(html, /x\.show === true && \/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(x\.checkedOn \|\| ""\)\) \|\| DRAFTS/);
});
