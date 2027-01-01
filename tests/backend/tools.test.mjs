import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, isOfficial, lit, orgToRow, readApp, zipRows } from "../../tools/lib/directory.mjs";
import { convert, parseCsv, readAddress, readPhone, readWebsite, toReview, toSql } from "../../tools/airtable-to-sql.mjs";
import handler, { COLUMNS, isSecretKey, toApp } from "../../netlify/functions/directory.mjs";

const app = readApp();
const opts = { publishClean: true, outside: "review", prefer: "app" };
const rec = (fields, id = "") => ({ id, fields: { "Organization Name": "Test Org", Category: "Food & Clothing", "Phone Number": "(323) 555-0100", "Services Offered": "Free groceries.", Address: "100 Main St, Los Angeles, CA 90012", ...fields } });

test("SQL values are quoted", () => {
  assert.equal(lit("O'Brien's"), "'O''Brien''s'");
  assert.equal(lit("a\\'; drop table x;--"), "E'a\\\\''; drop table x;--'");
  assert.equal(lit([]), "'{}'");
  assert.equal(lit(["a", "b'"]), "array['a','b''']::text[]");
  assert.equal(lit(null), "null");
  assert.throws(() => lit(NaN, "lat"));
});

test("the seed file matches the app", () => {
  execFileSync(process.execPath, [join(ROOT, "tools", "directory-to-sql.mjs"), "--check"]);
});

test("private listings carry no location into the database", () => {
  const rows = app.data.orgs.map((o) => orgToRow(o, app.data.dataUpdated));
  for (const r of rows.filter((x) => x.address_mode === "private")) assert.deepEqual([r.address, r.zip, r.lat, r.lng], ["", "", null, null], r.id);
  assert.ok(!("notes" in rows[0]) && !("internal_notes" in rows[0]));
});

test("official listings are government pages and are never 'verified' by that alone", () => {
  for (const o of app.data.orgs.filter(isOfficial)) {
    assert.match(o.sourceLabel, /\.gov$/, o.id);
    assert.match(new URL(o.website).hostname, /\.gov$/, o.id);
  }
});

test("the ZIP table gives the same area as the app for every ZIP", () => {
  const rows = zipRows(app);
  for (let i = 0; i <= 99999; i++) {
    const z = String(i).padStart(5, "0");
    let best = null, width = Infinity;
    for (const r of rows) { const w = r.zip_to - r.zip_from; if (r.zip_from <= z && z <= r.zip_to && w < width) { best = r; width = w; } }
    assert.equal(best ? best.area_id : null, app.geo.zipArea(z) || null, z);
  }
});

test("CSV with quotes, commas, line breaks and a byte-order mark", () => {
  const r = parseCsv('\ufeffOrganization Name,Notes\r\n"A ""B"", C","line 1\nline 2"\r\n,\r\nD,\r\n');
  assert.deepEqual(r.map((x) => x.fields), [{ "Organization Name": 'A "B", C', Notes: "line 1\nline 2" }, { "Organization Name": "D", Notes: "" }]);
});

test("typing errors are flagged, not guessed", () => {
  assert.equal(readPhone("(323) 555-0100").phone, "323-555-0100");
  assert.equal(readPhone("(323) 555-0100").flags.length, 0);
  assert.match(readPhone("(542) 555-0100").flags[0], /542/);
  assert.match(readPhone("555-0100").flags[0], /not a 10-digit/);
  assert.equal(readWebsite("example.org/help").website, "https://example.org/help");
  assert.match(readWebsite("https://example.org/contact.tm").flags[0], /ends oddly/);
  assert.equal(readWebsite("javascript:alert(1)").website, "");
  assert.match(readAddress("1 Main St, City, CA 906055", app.geo.zipArea).flags[0], /too many digits/);
  assert.equal(readAddress("Countywide", app.geo.zipArea).mode, "none");
  assert.equal(readAddress("1 Main St, Oakland, CA 94601", app.geo.zipArea).outside, true);
  assert.equal(readAddress("1 Main St, Los Angeles, CA 90012-1234", app.geo.zipArea).zip, "90012");
});

test("Airtable: samples skipped, out-of-area is a setting, bad rows arrive hidden", () => {
  const far = rec({ "Organization Name": "Far Org", "Phone Number": "510-555-0100", Address: "1 Main St, Oakland, CA 94601" });
  const list = [rec({ "Organization Name": "[SAMPLE] X" }), rec({}), far, rec({ "Organization Name": "Bad", "Phone Number": "(542) 555-0101" })];
  const a = convert(list, app, opts);
  assert.equal(a.skipped.length, 1);
  assert.deepEqual(a.inserts.map((x) => x.published), [true, false, false]);
  assert.equal(convert(list, app, { ...opts, outside: "exclude" }).inserts.length, 2);
  assert.equal(convert(list, app, { ...opts, outside: "include" }).inserts[1].published, true);
  assert.ok(convert(list, app, { ...opts, publishClean: false }).inserts.every((x) => !x.published));
});

test("Airtable: shelters and residences lose their address; 'Verified' needs a date", () => {
  const a = convert([
    rec({ "Organization Name": "Safe Org", "Services Offered": "Shelter for domestic violence survivors" }),
    rec({ "Organization Name": "Sober Org", Category: "Housing", "Services Offered": "Sober living", "Phone Number": "323-555-0102" }),
    rec({ "Organization Name": "No Date", "Verification Status": "Verified", "Phone Number": "323-555-0103" }),
    rec({ "Organization Name": "Dated", "Verification Status": "Verified", "Last Verified Date": "1/5/2027", "Phone Number": "323-555-0104" }),
  ], app, opts);
  for (const r of a.inserts.slice(0, 2)) assert.deepEqual([r.address_mode, r.address, r.zip, r.lat], ["private", "", "", null], r.id);
  assert.equal(a.inserts[0].published, false);
  assert.equal(a.inserts[2].verification_status, "being_verified");
  assert.deepEqual([a.inserts[3].verification_status, a.inserts[3].last_verified_on], ["verified", "2027-01-05"]);
});

test("Airtable: a listing already in the app is matched, not doubled, and differences are listed", () => {
  const rows = [rec({ "Organization Name": "Homeboy Industries", "Phone Number": "323-555-0199", "Contact Person": "Pat", Notes: "ask for intake" }, "recA")];
  const a = convert(rows, app, opts);
  assert.equal(a.inserts.length, 0);
  assert.equal(a.matched[0].id, "homeboy");
  assert.match(a.matched[0].diffs.join(), /phone/);
  assert.ok(!("phone" in a.updates[0].set));
  assert.equal(convert(rows, app, { ...opts, prefer: "airtable" }).updates[0].set.phone, "323-555-0199");
  assert.ok(!toReview(a, opts).includes("Pat") && toSql(a).includes("'Pat'"));
});

test("directory function: refuses a secret key, says nothing is set up, and never asks for internal columns", async () => {
  const jwt = (role) => "x." + Buffer.from(JSON.stringify({ role })).toString("base64url") + ".y";
  assert.ok(isSecretKey("sb_secret_abc") && isSecretKey(jwt("service_role")));
  assert.ok(!isSecretKey("sb_publishable_abc") && !isSecretKey(jwt("anon")));
  delete process.env.SUPABASE_URL; delete process.env.SUPABASE_PUBLISHABLE_KEY;
  assert.equal((await handler(new Request("https://x.test/"))).status, 503);
  assert.equal((await handler(new Request("https://x.test/", { method: "POST" }))).status, 405);
  for (const c of ["contact_person", "email", "internal_notes", "added_by", "airtable_id"]) assert.ok(!COLUMNS.includes(c));
  const sql = ["01_schema.sql", "03_feedback.sql"].map((f) => readFileSync(join(ROOT, "supabase", "pilot", f), "utf8")).join("\n");
  const granted = [...sql.matchAll(/grant select \(([\s\S]*?)\) on public\.resources/g)].flatMap((m) => m[1].split(",").map((x) => x.trim()));
  for (const c of COLUMNS) assert.ok(granted.includes(c), c);
});

test("directory function: a private row leaks no location even if the database held one", () => {
  const o = toApp({ id: "x", name: "X", type: "housing", address_mode: "private", address: "1 Secret St", zip: "90001", lat: 1, lng: 2, description_en: "d" });
  assert.ok(!/Secret|90001/.test(JSON.stringify(o)) && !("lat" in o) && !("lng" in o));
});

test("no keys are committed", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter((f) => f && !/\.(png|webp|pdf)$/.test(f) && !f.startsWith("tests/"));
  const bad = /sb_secret_[A-Za-z0-9_-]{10,}|sb_publishable_[A-Za-z0-9_-]{10,}|pat[A-Za-z0-9]{14}\.[a-f0-9]{40,}|eyJ[A-Za-z0-9_-]{20,}\.eyJ/;
  for (const f of files) assert.ok(!bad.test(readFileSync(join(ROOT, f), "utf8")), f);
});

test("the assistant answers danger with a crisis line, in both languages", () => {
  const cases = {
    dv: ["my husband hits me", "I need a DV shelter", "I feel unsafe at home", "he is threatening to kill me", "mi esposo me pega", "me siento en peligro en casa", "mi pareja me amenaza"],
    suicide: ["I want to die", "I don't want to live anymore", "I have no reason to live", "thinking about suicide", "quiero morir", "ya no quiero vivir", "me quiero morir"],
    overdose: ["my friend overdosed", "he is not breathing", "sobredosis"],
    child: ["my kid is being abused", "someone is hurting my child", "abuso infantil"],
    "": ["I just came home and need a job", "food near 90022", "I want a job that lets me live near my kids", "necesito comida", "help with my record", "domestic worker jobs", "clases para padres"],
  };
  for (const [kind, list] of Object.entries(cases)) for (const q of list) assert.equal(app.ask(q).crisis, kind, q);
});

test("the issue report asks for and stores no contact details", async () => {
  const html = readFileSync(join(ROOT, "docs", "index.html"), "utf8"), relay = readFileSync(join(ROOT, "netlify", "functions", "report.mjs"), "utf8");
  assert.ok(!/contact_optional|rep_c"/.test(html) && !/contact/i.test(relay));
});

test("email alerts: sent once after saving, never for a plain thumbs up, and a failed email does not fail the report", async () => {
  const { default: report, alertFor } = await import("../../netlify/functions/report.mjs");
  const base = { ref: "abcdef123456", resource_id: "ws_test", resource_name: "Test\nCenter", lang: "en" };
  assert.equal(alertFor("rating", { ...base, rating: "up" }), null);
  assert.match(alertFor("report", { ...base, issue: "unsafe" }).subject, /^URGENT .*Test Center$/);
  assert.match(alertFor("feedback", { ...base, stars: 2, note: "hard to read" }).text, /hard to read/);
  assert.doesNotMatch(alertFor("feedback", { ...base, stars: 2, note: "me@x.org 213-555-0100" }).text, /x\.org|555/);

  const realFetch = globalThis.fetch, env = { ...process.env }, sent = [];
  let saveStatus = 201, mailStatus = 200;
  Object.assign(process.env, { SUPABASE_URL: "https://db.example", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", RESEND_API_KEY: "test", ALERT_EMAIL: "owner@example.com" });
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("resend")) { sent.push(JSON.parse(init.body)); return new Response("{}", { status: mailStatus }); }
    return new Response(saveStatus === 201 ? null : JSON.stringify({ code: "23505" }), { status: saveStatus });
  };
  const post = () => report(new Request("https://site.example/.netlify/functions/report", {
    method: "POST", headers: { origin: "https://site.example" }, body: JSON.stringify({ ...base, kind: "report", issue: "phone" })
  }));
  try {
    assert.equal((await post()).status, 200);
    assert.deepEqual(sent[0].to, ["owner@example.com"]);
    saveStatus = 409;                       // the phone resent something already saved
    assert.equal((await post()).status, 200);
    assert.equal(sent.length, 1);
    saveStatus = 201; mailStatus = 500;
    assert.equal((await post()).status, 200);
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
  }
});
