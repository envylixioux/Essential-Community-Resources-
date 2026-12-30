/*
 * Runs the real schema and seed in a real Postgres and tries to break in.
 * Needs a throwaway database: set TEST_DATABASE=<name> plus the usual PG*
 * variables. Skipped otherwise. The database is dropped and made again.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { ROOT, readApp } from "../../tools/lib/directory.mjs";
import { convert, toSql } from "../../tools/airtable-to-sql.mjs";
import handler from "../../netlify/functions/directory.mjs";
import report from "../../netlify/functions/report.mjs";

const DB = process.env.TEST_DATABASE;
const skip = DB ? false : "TEST_DATABASE is not set";
const P = join(ROOT, "supabase", "pilot");
const run = (args, db = DB) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", db, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const q = (sql, role) => run(["-At", "-c", (role ? `set role ${role}; ` : "") + sql]).trim();
const refused = (sql, role, why) => {
  const r = spawnSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", DB, "-c", (role ? `set role ${role}; ` : "") + sql], { encoding: "utf8" });
  assert.notEqual(r.status, 0, "should have been refused: " + sql);
  assert.match(r.stderr, why, sql);
};
let server, base;

/* A stand-in for Supabase's REST address: answers the two reads the function
   makes by running them in this database as the public role. */
function rest() {
  return http.createServer((req, res) => {
    const u = new URL(req.url, "http://x"), table = u.pathname.replace("/rest/v1/", "");
    const role = req.headers.apikey === "sb_secret_test" ? "service_role" : "anon";
    /* A send: one insert as the public role, with Supabase's error shape. */
    if (req.method === "POST") {
      let body = ""; req.on("data", (d) => { body += d; }); req.on("end", () => {
        const row = JSON.parse(body), cols = Object.keys(row), v = (x) => (typeof x === "string" ? "'" + x.replace(/'/g, "''") + "'" : String(x));
        const r = spawnSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", "-d", DB, "-c", `set role ${role}; insert into public.${table} (${cols.join(",")}) values (${cols.map((c) => v(row[c])).join(",")})`], { encoding: "utf8" });
        if (r.status === 0) { res.statusCode = 201; return res.end(); }
        res.statusCode = 400; res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ code: (/ERROR:\s+(\w{5}):/.exec(r.stderr) || [])[1], hint: (/HINT:\s+(\S+)/.exec(r.stderr) || [])[1] || null }));
      });
      return;
    }
    try {
      const cols = u.searchParams.get("select"), order = u.searchParams.get("order").replace(/\.asc/g, "");
      const where = u.searchParams.get("published") ? "where published" : u.searchParams.get("kind") ? "where kind in ('type','section')" : "";
      const out = q(`select coalesce(json_agg(t), '[]') from (select ${cols} from public.${table} ${where} order by ${order} limit ${+u.searchParams.get("limit")} offset ${+u.searchParams.get("offset") || 0}) t`, role);
      res.setHeader("content-type", "application/json"); res.end(out);
    } catch (e) { res.statusCode = 401; res.end("{}"); }
  });
}

before(async () => {
  if (skip) return;
  run(["-c", `drop database if exists ${DB}`], "postgres");
  run(["-c", `create database ${DB}`], "postgres");
  for (const f of [join(ROOT, "tests", "backend", "supabase-roles.sql"), join(P, "01_schema.sql"), join(P, "02_seed.sql"), join(P, "03_feedback.sql")]) run(["-f", f]);
  server = rest(); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + server.address().port;
});
after(() => server && server.close());

test("the public can read published listings and nothing internal", { skip }, () => {
  for (const role of ["anon", "authenticated"]) {
    assert.equal(q("select count(*) from resources", role), String(readApp().data.orgs.length));
    for (const c of ["internal_notes", "contact_person", "email", "added_by", "airtable_id"]) refused(`select ${c} from resources`, role, /permission denied/);
    refused("select * from resources", role, /permission denied/);
    for (const v of ["verification_queue", "listing_freshness"]) refused(`select * from ${v}`, role, /permission denied/);
  }
});

test("the public cannot add, change, delete or empty anything", { skip }, () => {
  for (const role of ["anon", "authenticated"]) for (const t of ["resources", "categories", "areas", "zip_codes"]) {
    refused(`delete from ${t}`, role, /permission denied/);
    refused(`truncate ${t} cascade`, role, /permission denied/);
    refused(`insert into ${t} default values`, role, /permission denied/);
  }
  refused("update resources set phone = '1'", "anon", /permission denied/);
  refused("create table public.x (a int)", "anon", /permission denied/);
});

test("row-level security is on for every table", { skip }, () => {
  assert.equal(q("select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity"), "0");
});

test("a hidden listing disappears for the public, and a new one starts hidden", { skip }, () => {
  q("begin; update resources set published = false where id = 'homeboy'; commit");
  assert.equal(q("select count(*) from resources where id = 'homeboy'", "anon"), "0");
  q("update resources set published = true where id = 'homeboy'");
  q("insert into resources (id, name, type) values ('new_one', 'New', 'food')");
  assert.equal(q("select count(*) from resources where id = 'new_one'", "anon"), "0");
  q("delete from resources where id = 'new_one'");
});

test("the database refuses unsafe or careless rows", { skip }, () => {
  refused("update resources set address = '1 Main St' where address_mode = 'private'", null, /private_has_no_location/);
  refused("update resources set zip = '90001' where address_mode = 'private'", null, /private_has_no_zip/);
  refused("update resources set verification_status = 'verified' where id = 'homeboy'", null, /verified_has_date/);
  refused("update resources set home_categories = '{hosing}' where id = 'homeboy'", null, /Unknown category or topic: home:hosing/);
  refused("update resources set website = 'javascript:alert(1)' where id = 'homeboy'", null, /website/);
  refused("update resources set phone = '', website = '' where id = 'homeboy'", null, /published_is_reachable/);
});

test("freshness and the call list follow the 30-day rule", { skip }, () => {
  q("update resources set verification_status = 'verified', last_verified_on = current_date where id = 'homeboy'");
  assert.equal(q("select confirmed_last_30_days from listing_freshness where category = 'All listings'"), "1");
  assert.equal(q("select count(*) from verification_queue where id = 'homeboy'"), "0");
  q("alter table resources disable trigger user; update resources set last_verified_on = greatest(current_date - 31, date '2026-01-01') where id = 'homeboy'; alter table resources enable trigger user");
  assert.equal(q("select confirmed_last_30_days from listing_freshness where category = 'All listings'"), "0");
  assert.match(q("select reason from verification_queue where id = 'homeboy'"), /31 days ago/);
  assert.equal(q("select call_order from verification_queue limit 1"), "1");
  q("update resources set verification_status = 'being_verified', last_verified_on = null where id = 'homeboy'");
});

test("a job fair shows until it ends, then disappears for the public", { skip }, () => {
  q(`insert into resources (id, name, type, published, website, description_en, sections, home_categories, event_starts_at, event_ends_at, source_label, source_url) values
     ('fair_now', 'Fair now', 'employment', true, 'https://example.org', 'd', '{foster,disability}', '{jobs}', now() - interval '1 hour', now() + interval '1 hour', 'Example', 'https://example.org/post'),
     ('fair_past', 'Fair past', 'employment', true, 'https://example.org', 'd', '{foster}', '{jobs}', now() - interval '3 hours', now() - interval '1 minute', 'Example', '')`);
  assert.equal(q("select string_agg(id, ',') from resources where event_ends_at is not null", "anon"), "fair_now");
  assert.match(q("select reason from verification_queue limit 1"), /^event on .*confirm it is still on/);
  assert.equal(q("select published from listing_freshness where category = 'All listings'"), String(readApp().data.orgs.length));
  refused("update resources set event_ends_at = null where id = 'fair_now'", null, /event_has_both_times/);
  refused("update resources set sections = '{fostr}' where id = 'fair_now'", null, /section:fostr/);
  q("delete from resources where id like 'fair_%'");
});

test("a new section and a new listing type reach the app with no code change", { skip }, async () => {
  q("insert into categories (kind, id, label_en, label_es) values ('section', 'veterans', 'Veterans', 'Veteranos'), ('type', 'veterans', 'Veterans', 'Veteranos')");
  process.env.SUPABASE_URL = base; process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  const j = await (await handler(new Request("https://x.test/"))).json();
  assert.deepEqual(j.sections.map((x) => x.id), ["disability", "autism", "foster", "veterans"]);
  assert.deepEqual(j.types.veterans, { en: "Veterans", es: "Veteranos" });
  q("update categories set show_in_app = false where kind = 'section' and id = 'veterans'");
  assert.equal(q("select count(*) from categories where kind = 'section' and id = 'veterans'", "anon"), "0");
  q("delete from categories where id = 'veterans'");
});

test("the seed can run twice and never overwrites an edit", { skip }, () => {
  q("update resources set phone = '323-555-0000' where id = 'homeboy'");
  run(["-f", join(P, "02_seed.sql")]);
  assert.equal(q("select phone from resources where id = 'homeboy'"), "323-555-0000");
  q("update resources set phone = '323-526-1254' where id = 'homeboy'");
});

test("the function returns exactly what the app has built in", { skip }, async () => {
  process.env.SUPABASE_URL = base; process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  const res = await handler(new Request("https://x.test/"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("netlify-cdn-cache-control"), /durable/);
  const j = await res.json(), byId = Object.fromEntries(j.orgs.map((o) => [o.id, o])), app = JSON.parse(JSON.stringify(readApp()));
  assert.equal(j.orgs.length, app.data.orgs.length);
  assert.ok(j.updated > app.data.builtOn);
  for (const o of app.data.orgs) {
    const r = byId[o.id];
    for (const k of ["name", "tag", "phone", "website", "addressMode"]) assert.equal(r[k] || "", o[k] || "", o.id + "." + k);
    assert.deepEqual(r.desc, o.desc, o.id); assert.deepEqual(r.hours, o.hours, o.id);
    for (const k of ["homeCats", "reentryTiles", "youthTopics", "lifeTopics", "seniorTopics", "lgbtqTopics", "libTopics", "transitTopics", "transitAreas", "jobTopics", "social"]) assert.deepEqual(r[k] || [], o[k] || [], o.id + "." + k);
    if (o.addressMode !== "private") { assert.equal(r.address || "", o.address || ""); assert.equal(r.lat ?? null, o.lat ?? null); }
  }
  const text = JSON.stringify(j);
  for (const o of app.data.orgs) if (o.notes && o.notes.length > 25) assert.ok(!text.includes(o.notes), "notes leaked: " + o.id);
});

test("the function fails cleanly when the database is down", { skip }, async () => {
  process.env.SUPABASE_URL = "http://127.0.0.1:9";
  const res = await handler(new Request("https://x.test/"));
  assert.equal(res.status, 502); assert.equal(res.headers.get("cache-control"), "no-store");
});

test("an Airtable import loads, twice, and its private fields stay private", { skip }, () => {
  const out = convert([
    { id: "rec1", fields: { "Organization Name": "Homeboy Industries", Category: "Employment & Job Training", "Phone Number": "323-526-1254", "Contact Person": "Pat O'Neil", Notes: "back\\slash" } },
    { id: "rec2", fields: { "Organization Name": "New Pantry", Category: "Food & Clothing", "Phone Number": "323-555-0142", "Services Offered": "Groceries", Address: "1 Main St, Los Angeles, CA 90012", Email: "a@example.org", "Languages Spoken": ["English", "Spanish"] } },
  ], readApp(), { publishClean: true, outside: "review", prefer: "app" });
  const dir = mkdtempSync(join(tmpdir(), "cla-")), f = join(dir, "i.sql"); writeFileSync(f, toSql(out));
  run(["-f", f]); run(["-f", f]);
  assert.equal(q("select contact_person || '|' || internal_notes || '|' || airtable_id from resources where id = 'homeboy'"), "Pat O'Neil|Airtable: back\\slash|rec1");
  assert.equal(q("select languages from resources where id = 'at_new_pantry'", "anon"), "{English,Spanish}");
  refused("select email from resources", "anon", /permission denied/);
});

test("a backup restores every row", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "cla-")), file = join(dir, "b.json"), sql = join(dir, "r.sql");
  const sum = () => q("select md5(string_agg(t::text, '' order by id)) from resources t") + q("select count(*) from zip_codes");
  const env = { ...process.env, SUPABASE_URL: base, SUPABASE_SECRET_KEY: "sb_secret_test" }, tool = join(ROOT, "tools", "backup-directory.mjs");
  return new Promise((ok, fail) => import("node:child_process").then(({ execFile }) => execFile(process.execPath, [tool, file], { env }, (e, so, se) => {
    try {
      assert.ifError(e); const was = sum();
      execFileSync(process.execPath, [tool, "--restore", file, sql]);
      q("truncate resources, zip_codes, areas, categories cascade"); run(["-f", sql]);
      assert.equal(sum(), was); ok();
    } catch (x) { fail(x); }
  })));
});

/* ---------- ratings and reports ---------- */
const SITE = "https://x.test";
const send = async (body, headers = { origin: SITE }) => {
  process.env.SUPABASE_URL = base; process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  const r = await report(new Request(SITE + "/.netlify/functions/report", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
  return [r.status, await r.json()];
};
const wipe = () => q("truncate app_ratings, listing_ratings, listing_reports; update resources set recheck_since = null, verification_status = 'being_verified', last_verified_on = null where id = 'homeboy'");

test("a visitor can send a rating, once, and nothing about them is kept", { skip }, async () => {
  wipe();
  const r = { kind: "feedback", ref: "abcdef123456", stars: 4, found: "some", note: "Call me 323-555-0142 or a.b@example.org, it's good", lang: "es", ip: "1.2.3.4", name: "Pat" };
  assert.deepEqual(await send(r), [200, { ok: true }]);
  assert.deepEqual(await send(r), [200, { ok: true }], "a resend is fine");
  assert.equal(q("select count(*) || '|' || max(stars) || '|' || max(found) || '|' || max(comment) || '|' || max(lang) from app_ratings"), "1|4|some|Call me [removed] or [removed], it's good|es");
  assert.equal(q("select bool_and(sent_at = date_trunc('hour', sent_at)) from app_ratings"), "t");
  assert.equal(q("select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_name = 'app_ratings'"), "id,ref,sent_at,stars,found,comment,lang");
  assert.equal((await send({ kind: "feedback", ref: "abcdef123457", stars: 9 }))[0], 400);
  assert.equal((await send({ kind: "rating", ref: "abcdef123458", rating: "down", resource_id: "homeboy", note: "" }))[0], 200);
  assert.equal(q("select average_stars from rating_summary"), "4.0");
});

test("nobody can read, change or delete what others sent, or fill in team fields", { skip }, async () => {
  wipe(); await send({ kind: "report", ref: "bbbbbbbb1", resource_type: "resource", resource_id: "homeboy", issue: "phone", description: "x" });
  for (const role of ["anon", "authenticated"]) {
    for (const t of ["app_ratings", "listing_ratings", "listing_reports", "review_list", "rating_summary"]) refused(`select * from ${t}`, role, /permission denied/);
    for (const t of ["app_ratings", "listing_ratings", "listing_reports"]) {
      refused(`delete from ${t}`, role, /permission denied/); refused(`update ${t} set comment = ''`, role, /permission denied|does not exist/); refused(`truncate ${t}`, role, /permission denied/);
    }
  }
  refused("insert into listing_reports (ref, resource_id, issue, status) values ('cccccccc1', 'homeboy', 'phone', 'fixed')", "anon", /permission denied/);
  refused("insert into listing_reports (ref, resource_id, issue, resource_name) values ('cccccccc1', 'homeboy', 'phone', 'fake')", "anon", /permission denied/);
  refused("insert into app_ratings (ref, stars) values ('cccccccc1', 5)", "authenticated", /permission denied/);
  refused("insert into app_ratings (ref, stars) values ('cccccccc1', 5) returning id", "anon", /permission denied/);
});

test("reports reach the review list, most urgent first", { skip }, async () => {
  wipe();
  await send({ kind: "report", ref: "dddddddd1", resource_type: "resource", resource_id: "urm", issue: "website", description: "" });
  await send({ kind: "report", ref: "dddddddd2", resource_type: "resource", resource_id: "homeboy", resource_name: "Fake name", issue: "unsafe", description: "staff" });
  await send({ kind: "report", ref: "dddddddd3", resource_type: "missing", resource_id: "search:secret words", description: "Add the pantry on 5th" });
  assert.equal((await send({ kind: "report", ref: "dddddddd4", resource_type: "missing", description: "" }))[0], 400);
  assert.equal(q("select string_agg(listing || '/' || issue, ', ') from review_list"), "Homeboy Industries/unsafe, Union Rescue Mission/website, Missing from the app/missing");
  assert.equal(q("select count(*) from listing_reports where resource_id like '%secret%' or details like '%secret%'"), "0");
  q("update listing_reports set status = 'fixed' where resource_id = 'urm'");
  assert.equal(q("select closed_on = current_date from listing_reports where resource_id = 'urm'"), "t");
  assert.equal(q("select count(*) from review_list"), "2");
});

test("one person cannot change a label, two separate reports can, and no report hides a listing", { skip }, async () => {
  wipe(); q("update resources set verification_status = 'verified', last_verified_on = current_date where id = 'homeboy'");
  const shown = async () => { process.env.SUPABASE_URL = base; return (await (await handler(new Request(SITE))).json()).orgs.find((o) => o.id === "homeboy"); };
  for (const n of [1, 2, 3]) await send({ kind: "report", ref: "eeeeeeee" + n, resource_type: "resource", resource_id: "homeboy", issue: "closed", description: "" });
  assert.equal((await shown()).status, "verified", "three taps in one hour count as one");
  q("alter table listing_reports disable trigger user; update listing_reports set sent_at = sent_at - interval '2 hours' where ref = 'eeeeeeee1'; alter table listing_reports enable trigger user");
  await send({ kind: "report", ref: "eeeeeeee4", resource_type: "resource", resource_id: "homeboy", issue: "unsafe", description: "" });
  let o = await shown();
  assert.ok(o, "still listed"); assert.equal(o.status, "being_verified"); assert.equal(o.recheck, true); assert.equal(o.verifiedOn, undefined);
  assert.equal(q("select verification_status || published from resources where id = 'homeboy'"), "verifiedtrue", "the listing itself is untouched");
  q("update listing_reports set status = 'no_problem' where resource_id = 'homeboy'");
  o = await shown(); assert.equal(o.status, "verified"); assert.equal(o.recheck, undefined);
});

test("robots, other sites and floods are turned away", { skip }, async () => {
  wipe();
  const ok = (n, more) => ({ kind: "feedback", ref: "ffffffff" + n, stars: 5, ...more });
  assert.equal((await send(ok(1), { origin: "https://evil.test" }))[0], 403);
  assert.equal((await send(ok(1), {}))[0], 403);
  assert.deepEqual(await send(ok(1, { leave_empty: "buy now" })), [200, { ok: true }]);
  assert.equal(q("select count(*) from app_ratings"), "0");
  q("insert into app_ratings (ref, stars) select 'load' || lpad(g::text, 6, '0'), 1 from generate_series(1, 60) g");
  assert.deepEqual(await send(ok(2)), [429, { ok: false, error: "busy, try later", drop: false }]);
  wipe();
});
