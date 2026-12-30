#!/usr/bin/env node
/*
 * Moves the Airtable Resources table into the Connect LA database.
 *
 *   node tools/airtable-to-sql.mjs EXPORT --out FOLDER [options]
 *
 * EXPORT is either the CSV from Airtable (Resources table → ⋯ → Download CSV)
 * or a JSON list of records ({ id, fields }). Airtable itself is never touched.
 *
 * Writes two files to FOLDER, which must be outside this public repository
 * because they hold contact names, emails and team notes:
 *   airtable-import.sql   run in the Supabase SQL Editor after 02_seed.sql
 *   airtable-review.md    what matched, what is new, and what a person must check
 *
 * Options
 *   --publish-clean            show new listings that have nothing to check, with
 *                              the "Being verified" notice. Without it every new
 *                              listing arrives hidden.
 *   --outside-socal include    also bring in listings outside the area the app
 *   --outside-socal exclude    covers, or leave them out. Default "review":
 *                              bring them in hidden and list them.
 *   --prefer airtable          when a listing is in both places and they differ,
 *                              use Airtable's phone, website, address and hours.
 *                              Default "app": keep the app's and list the difference.
 *
 * It flags likely typing errors; it does not guess the right value.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, insertSql, lit, orgToRow, readApp } from "./lib/directory.mjs";

export function parseCsv(text) {
  const rows = []; let row = [], cell = "", quoted = false;
  const t = text.replace(/^\ufeff/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim());
  return rows.filter((r) => r.some((c) => c.trim())).map((r) => ({ id: "", fields: Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])) }));
}

const USED = ["Organization Name", "Category", "Contact Person", "Phone Number", "Email", "Address", "Website", "Hours of Operation",
  "Services Offered", "Eligibility Requirements", "Cost", "Languages Spoken", "Verification Status", "Last Verified Date", "Notes", "Added By"];
const IGNORED = ["Follow-Up Needed", "Date Added", "Follow-Up Log", "App ID"];

const text = (v) => (v == null ? "" : Array.isArray(v) ? v.map(text).join(", ") : typeof v === "object" ? String(v.name ?? v.email ?? "") : String(v)).replace(/[ \t]+/g, " ").trim();
const words = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/\b(the|inc|llc|of|and|los angeles|la)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const slug = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50);

const AREA_CODES = new Set(("209 213 279 310 323 341 350 357 369 408 415 424 442 510 530 559 562 619 626 628 650 657 661 669 707 714 738 747 760 805 818 820 831 837 840 858 909 916 925 935 949 951 " +
  "800 833 844 855 866 877 888").split(" "));
export function readPhone(raw) {
  const s = text(raw), flags = [];
  if (!s) return { phone: "", flags };
  if (/^\D*(211|988|311|711)\D*$/.test(s)) return { phone: s.replace(/\D/g, ""), flags };
  const all = [...s.matchAll(/(?:\+?1[\s.-]*)?\(?(\d{3})\)?[\s.-]*(\d{3})[\s.-]*(\d{4})(?!\d)/g)];
  if (!all.length) return { phone: "", flags: [`phone "${s}" is not a 10-digit number`] };
  const [, a, b, c] = all[0];
  if (!AREA_CODES.has(a)) flags.push(`phone ${a}-${b}-${c}: ${a} is not a California or toll-free area code`);
  if (all.length > 1) flags.push("more than one phone number; only the first is used");
  if (/\b(ext|x)\.?\s*\d+/i.test(s)) flags.push(`phone has an extension: "${s}"`);
  return { phone: `${a}-${b}-${c}`, flags };
}

export function readWebsite(raw) {
  let s = text(raw); const flags = [];
  if (!s) return { website: "", flags };
  if (/\s/.test(s)) { flags.push(`website "${s}" holds more than one address; only the first is used`); s = s.split(/[\s,;]+/)[0]; }
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let u; try { u = new URL(s); } catch { return { website: "", flags: [`website "${text(raw)}" is not a web address`] }; }
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) || /["<>]/.test(s)) return { website: "", flags: [`website "${text(raw)}" is not a web address`] };
  if (/\.(tm|htm1|hmtl|ogr|cmo|con)$/i.test(u.hostname + u.pathname.replace(/\/$/, ""))) flags.push(`website ends oddly, check it: ${s}`);
  return { website: s, flags };
}

export function readAddress(raw, zipArea) {
  const s = text(raw).replace(/\s*\n\s*/g, ", "), flags = [];
  const none = { address: "", zip: "", mode: "none", area: null, outside: false };
  if (!s) return { ...none, flags: ["no address"] };
  if (/^(countywide|county-?wide|mobile|statewide|nationwide|online|virtual|phone|hotline|n\/?a|varies|multiple|various)\b/i.test(s)) return { ...none, flags };
  if (/\bP\.?\s*O\.?\s*Box\b/i.test(s)) return { ...none, flags: ["address is a P.O. box, so no walk-in location is shown"] };
  const long = /\b\d{6,}\s*$/.exec(s);
  if (long) flags.push(`ZIP "${long[0].trim()}" has too many digits`);
  const zip = (/\b(\d{5})(?:-\d{4})?\s*(?:,?\s*(?:USA|United States))?\s*$/.exec(s) || [])[1] || "";
  if (!zip && !long) flags.push("address has no ZIP code");
  if (!/\d/.test(s.replace(/\d{5}(-\d{4})?\s*$/, ""))) flags.push("address has no street number");
  if (!/,/.test(s)) flags.push("address may be missing its city");
  const area = zip ? zipArea(zip) : null;
  return { address: s, zip, mode: "unconfirmed", area, outside: !!zip && !area, flags };
}

/* Airtable category → where the app shows it. First match wins. */
const CATS = [
  [/hous|shelter/i, "housing", ["housing"], ["housing"]],
  [/employ|job|work/i, "employment", ["jobs"], ["employment"]],
  [/legal|record|expung/i, "legal", ["docs"], ["legal"]],
  [/\bid\b|document|vital/i, "iddocs", ["docs"], ["iddocs"]],
  [/food|meal/i, "food", ["food"], ["food"]],
  [/health|medical|mental|substance|recovery|treatment/i, "health", ["health"], ["health"]],
  [/older|senior|aging/i, "seniors", ["seniors"], []],
  [/family|child|youth/i, "youth", ["youth"], ["family"]],
  [/transport|transit/i, "transport", ["transport"], ["transport"]],
  [/life skill|education|financ/i, "lifeskills", [], ["education"]],
  [/lgbt/i, "lgbtq", [], []],
  [/librar|wi-?fi/i, "library", [], []],
  [/cloth/i, "wraparound", ["clothing"], ["clothing"]],
];
const REENTRY = /re-?entry|incarcerat|parole|probation|justice[- ](involved|impacted)|formerly|returning (home|citizen)|second chance|prison/i;
const DV = /domestic violence|intimate partner|battered|safe ?house|human trafficking|\bDV\b/i;
const HOME = /shelter|transitional|sober living|residen|housing|recovery home/i;

export function convert(records, app, opts = {}) {
  const o = { publishClean: false, outside: "review", prefer: "app", ...opts };
  const existing = app.data.orgs.map((x) => orgToRow(x, app.data.dataUpdated));
  const digits = (p) => p.replace(/\D/g, "");
  const byPhone = new Map(), byName = new Map();
  existing.forEach((r) => {
    const d = digits(r.phone); if (d.length === 10) byPhone.set(d, byPhone.has(d) ? null : r);
    byName.set(words(r.name), r);
  });
  const taken = new Set(existing.map((r) => r.id)), out = { inserts: [], updates: [], matched: [], fresh: [], skipped: [], unknown: [] };
  const seenPhone = new Map(), usedMatch = new Map();
  const headers = new Set(records.flatMap((r) => Object.keys(r.fields)));
  out.unknown = [...headers].filter((h) => !USED.includes(h) && !IGNORED.includes(h));
  out.missing = ["Organization Name", "Category", "Phone Number", "Services Offered"].filter((h) => !headers.has(h));

  for (const rec of records) {
    const f = rec.fields, name = text(f["Organization Name"]);
    if (!name) { out.skipped.push(["(no name)", "no organization name"]); continue; }
    if (/^\[?sample\b/i.test(name)) { out.skipped.push([name, "sample row"]); continue; }
    const flags = [], p = readPhone(f["Phone Number"]), w = readWebsite(f["Website"]), a = readAddress(f["Address"], app.geo.zipArea);
    flags.push(...p.flags, ...w.flags, ...a.flags);
    if (a.outside) {
      if (o.outside === "exclude") { out.skipped.push([name, `outside the area the app covers (ZIP ${a.zip})`]); continue; }
      if (o.outside === "review") flags.push(`ZIP ${a.zip} is outside the area the app covers`);
    }
    const d = digits(p.phone);
    if (d.length === 10) { if (seenPhone.has(d)) flags.push(`same phone as "${seenPhone.get(d)}" in Airtable`); else seenPhone.set(d, name); }

    const services = text(f["Services Offered"]).slice(0, 900), category = text(f["Category"]);
    const extra = {
      eligibility: text(f["Eligibility Requirements"]).slice(0, 300), cost: text(f["Cost"]).slice(0, 120),
      languages: (Array.isArray(f["Languages Spoken"]) ? f["Languages Spoken"].map(text) : text(f["Languages Spoken"]).split(/\s*[,;]\s*/)).filter(Boolean),
      contact_person: text(f["Contact Person"]), email: text(f["Email"]), internal_notes: text(f["Notes"]), added_by: text(f["Added By"]),
      airtable_id: rec.id || null,
    };
    const saysVerified = /^verified/i.test(text(f["Verification Status"])), on = (/^(\d{4}-\d{2}-\d{2})/.exec(text(f["Last Verified Date"])) || [])[1] ||
      ((m) => (m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null))(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text(f["Last Verified Date"])));
    if (saysVerified && !on) flags.push('marked "Verified" with no date, so it stays "Being verified"');
    const verified = saysVerified && !!on;

    const match = byName.get(words(name)) || (d.length === 10 && byPhone.get(d)) || null;
    if (match && !usedMatch.has(match.id)) {
      usedMatch.set(match.id, name);
      const diffs = [], set = {};
      const compare = (col, theirs, same) => {
        if (!theirs || same) return;
        if (match[col]) diffs.push(`${col}: app has "${match[col]}", Airtable has "${theirs}"`);
        if (!match[col] || o.prefer === "airtable") set[col] = theirs;
      };
      const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
      const locked = match.address_mode === "private" || match.address_mode === "none";
      compare("phone", p.flags.length ? "" : p.phone, digits(match.phone) === d);
      compare("website", w.flags.length ? "" : w.website, host(match.website) === host(w.website));
      if (!locked && a.mode === "unconfirmed") {
        const same = words(match.address).slice(0, 12) === words(a.address).slice(0, 12);
        compare("address", a.flags.length ? "" : a.address, same);
        if (set.address) { set.zip = a.zip; set.address_mode = "unconfirmed"; const pt = app.geo.AREAS[a.area]?.p; set.lat = pt?.[0] ?? null; set.lng = pt?.[1] ?? null; }
      }
      const hours = text(f["Hours of Operation"]).slice(0, 200);
      compare("hours_en", hours, words(hours) === words(match.hours_en));
      if (set.hours_en) { set.hours_es = ""; flags.push("hours need a Spanish version"); }
      if (verified && match.verification_status !== "official") { set.verification_status = "verified"; set.last_verified_on = on; }
      /* Fill blanks only; never replace what the team already typed. */
      const fill = Object.entries(extra).filter(([, v]) => (Array.isArray(v) ? v.length : v));
      out.updates.push({ id: match.id, set, fill });
      out.matched.push({ name, id: match.id, diffs, flags });
      continue;
    }
    if (match) flags.push(`looks like the same place as "${usedMatch.get(match.id)}" (${match.id})`);

    const cat = CATS.find(([re]) => re.test(category));
    if (!cat) flags.push(`category "${category || "(blank)"}" has no matching section, filed under Community orgs`);
    const [, type, home, topics] = cat || [null, "wraparound", [], ["wraparound"]];
    const all = [name, category, services, extra.eligibility, extra.internal_notes].join(" ");
    let mode = a.mode;
    if (mode === "unconfirmed" && DV.test(all)) { mode = "private"; flags.push("mentions domestic violence or trafficking, so the address was dropped"); }
    else if (mode === "unconfirmed" && (type === "housing" || /transitional|sober living|recovery home/i.test(all)) && HOME.test(all)) { mode = "private"; flags.push("housing: address kept private until someone confirms it can be public"); }
    if (!services) flags.push("no description");
    if (!p.phone && !w.website) flags.push("no phone or website");
    const place = mode === "unconfirmed", pt = place && a.area ? app.geo.AREAS[a.area].p : null;
    let id = "at_" + slug(name); for (let n = 2; taken.has(id); n++) id = "at_" + slug(name) + "_" + n;
    taken.add(id);
    const blocking = flags.filter((x) => !/^housing: address|^address may be missing|^no address$|P\.O\. box/.test(x));
    const publish = o.publishClean && !blocking.length;
    out.inserts.push({
      id, name, published: publish, type, home_categories: home, is_reentry: REENTRY.test(all), is_lgbtq: type === "lgbtq", reentry_topics: topics,
      phone: p.phone, website: w.website, address_mode: mode, address: place ? a.address : "", zip: mode === "private" ? "" : a.zip,
      lat: pt ? pt[0] : null, lng: pt ? pt[1] : null, hours_en: text(f["Hours of Operation"]).slice(0, 200), description_en: services,
      verification_status: verified ? "verified" : "being_verified", last_verified_on: verified ? on : null, details_checked_on: null,
      source_label: "Connect LA team directory", ...extra,
    });
    out.fresh.push({ name, id, published: publish, flags });
  }
  return out;
}

export function toSql(out) {
  const now = "-- Connect LA: Airtable import. Holds contact names, emails and team notes. Keep it private.\nbegin;\n";
  const ups = out.updates.map(({ id, set, fill }) => {
    const parts = Object.entries(set).map(([c, v]) => `${c} = ${lit(v, c)}`);
    fill.forEach(([c, v]) => parts.push(Array.isArray(v) ? `${c} = case when cardinality(${c}) = 0 then ${lit(v, c)} else ${c} end`
      : c === "airtable_id" ? `${c} = coalesce(${c}, ${lit(v)})` : c === "internal_notes"
        ? `${c} = case when position(${lit(v)} in ${c}) > 0 then ${c} when ${c} = '' then ${lit("Airtable: " + v)} else ${c} || E'\\n' || ${lit("Airtable: " + v)} end`
        : `${c} = case when ${c} = '' then ${lit(v)} else ${c} end`));
    return parts.length ? `update public.resources set ${parts.join(", ")} where id = ${lit(id)};\n` : "";
  }).join("");
  return now + ups + insertSql("resources", out.inserts, "on conflict (id) do nothing") + "commit;\n";
}

export function toReview(out, opts) {
  const list = (xs) => (xs.length ? xs.map((x) => "- " + x).join("\n") : "- none") + "\n";
  const flagged = [...out.matched, ...out.fresh].filter((x) => x.flags.length);
  return `# Airtable import review\n\n` +
    `${out.matched.length} already in the app, ${out.fresh.length} new (${out.fresh.filter((x) => x.published).length} ready to show, ${out.fresh.filter((x) => !x.published).length} hidden), ${out.skipped.length} left out.\n` +
    `Settings: publish-clean ${opts.publishClean ? "on" : "off"}, outside-socal ${opts.outside}, prefer ${opts.prefer}.\n\n` +
    (out.missing.length ? `**Expected columns not found:** ${out.missing.join(", ")}\n\n` : "") +
    (out.unknown.length ? `Columns not imported: ${out.unknown.join(", ")}\n\n` : "") +
    `## Check these\n` + list(flagged.map((x) => `**${x.name}** (${x.id}): ${x.flags.join("; ")}`)) +
    `\n## The app and Airtable disagree\n` + list(out.matched.filter((x) => x.diffs.length).map((x) => `**${x.name}** (${x.id}): ${x.diffs.join("; ")}`)) +
    `\n## New listings\nThese have English text only, so Spanish readers see English until someone adds it.\n` + list(out.fresh.map((x) => `${x.name} (${x.id})${x.published ? "" : ", hidden"}`)) +
    `\n## Already in the app\n` + list(out.matched.map((x) => `${x.name} → ${x.id}`)) +
    `\n## Left out\n` + list(out.skipped.map(([n, why]) => `${n}: ${why}`));
}

function main(argv) {
  const val = (n) => { const i = argv.indexOf(n); return i > -1 ? argv[i + 1] : undefined; };
  const file = argv[0], folder = val("--out");
  const opts = { publishClean: argv.includes("--publish-clean"), outside: val("--outside-socal") || "review", prefer: val("--prefer") || "app" };
  const bad = !file || file.startsWith("--") || !folder ? "Usage: node tools/airtable-to-sql.mjs EXPORT.csv --out FOLDER [--publish-clean] [--outside-socal review|include|exclude] [--prefer app|airtable]"
    : !["review", "include", "exclude"].includes(opts.outside) ? "--outside-socal must be review, include or exclude"
    : !["app", "airtable"].includes(opts.prefer) ? "--prefer must be app or airtable"
    : (resolve(folder) + sep).startsWith(resolve(ROOT) + sep) ? "Choose a folder outside this repository: it is public, and these files hold contact names and emails." : "";
  if (bad) { console.error(bad); process.exit(1); }
  const raw = readFileSync(file, "utf8");
  let records;
  if (/^\s*[[{]/.test(raw)) { const j = JSON.parse(raw); records = (Array.isArray(j) ? j : j.records).map((r) => ({ id: r.id || "", fields: r.fields || r.cellValuesByFieldName || r })); }
  else records = parseCsv(raw);
  const out = convert(records, readApp(), opts);
  if (out.missing.includes("Organization Name")) { console.error("No \"Organization Name\" column. Is this the Resources table?"); process.exit(1); }
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "airtable-import.sql"), toSql(out));
  writeFileSync(join(folder, "airtable-review.md"), toReview(out, opts));
  console.log(`${records.length} records: ${out.matched.length} already in the app, ${out.fresh.length} new, ${out.skipped.length} left out. See airtable-review.md.`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
