/*
 * Shared helpers for the directory tools. No dependencies.
 *
 * readApp()    loads the data that is built into docs/index.html
 * orgToRow()   one app listing -> one row of public.resources
 * insertSql()  rows -> SQL text, with every value quoted here and nowhere else
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const APP_FILE = join(ROOT, "docs", "index.html");

/* App list field -> column, and the categories.kind its values belong to. */
export const LISTS = [
  ["homeCats", "home_categories", "home"],
  ["reentryTiles", "reentry_topics", "reentry"],
  ["youthTopics", "youth_topics", "youth"],
  ["lifeTopics", "life_topics", "life"],
  ["seniorTopics", "senior_topics", "senior"],
  ["lgbtqTopics", "lgbtq_topics", "lgbtq"],
  ["libTopics", "library_topics", "library"],
  ["transitTopics", "transport_topics", "transport"],
  ["jobTopics", "job_topics", "job"],
];
const START = { start: "seniors", youthStart: "youth", lgbtqStart: "lgbtq", transitStart: "transport", libStart: "library" };

export function readApp(file = APP_FILE) {
  const html = readFileSync(file, "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const window = {};
  const ctx = vm.createContext({ window });
  /* The last script is the app itself and needs a browser; the rest is data. */
  scripts.slice(0, -1).forEach((s) => vm.runInContext(s, ctx));
  const app = scripts.at(-1);
  const grab = (from, to) => {
    const a = app.indexOf(from), b = app.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error("Could not find " + from + " in the app");
    return app.slice(a, b);
  };
  const geo = vm.runInContext(
    "(function(){ var DIR = {};" + grab("var AREAS = {", "function inLACounty") +
      "return { AREAS: AREAS, ZIPS: ZIPS, RANGES: RANGES, SOCAL_ZIPS: SOCAL_ZIPS, SOCAL_RANGES: SOCAL_RANGES, zipArea: zipArea };})()", ctx);
  return { data: window.CLA_DATA, reentry: window.CLA_REENTRY, i18n: window.CLA_I18N, geo, ask: window.CLA_ASK.interpret };
}

/* official: "gov" marks a government agency's own program or phone line. It
   shows the source and "Call ahead", never "Human verified". A county page
   that lists somebody else's nonprofit does not count. */
export const isOfficial = (o) => o.official === "gov";

export function orgToRow(o, dataUpdated) {
  const hidden = o.addressMode === "private" || o.addressMode === "none";
  const official = isOfficial(o);
  const row = {
    id: o.id, name: o.name, published: true, type: o.tag,
    is_reentry: !!o.reentry, is_lgbtq: !!o.lgbtq,
    transport_areas: o.transitAreas || [],
    start_here_on: Object.keys(START).filter((k) => o[k]).map((k) => START[k]),
    phone: o.phone || "", phone_note_en: o.phoneNote?.en || "", phone_note_es: o.phoneNote?.es || "",
    website: o.website || "", social: o.social || [], signup_url: o.cprLink || "",
    address_mode: o.addressMode, address: hidden ? "" : o.address || "", zip: o.addressMode === "private" ? "" : o.zip || "",
    lat: hidden ? null : o.lat ?? null, lng: hidden ? null : o.lng ?? null,
    hours_en: o.hours?.en || "", hours_es: o.hours?.es || "",
    description_en: o.desc?.en || "", description_es: o.desc?.es || "",
    verification_status: o.verified && o.verifiedOn ? "verified" : official ? "official" : "being_verified",
    last_verified_on: o.verified && o.verifiedOn ? o.verifiedOn : null,
    details_checked_on: o.checkedOn || dataUpdated, source_label: official ? o.sourceLabel : o.source || "",
  };
  for (const [field, column] of LISTS) row[column] = o[field] || [];
  return row;
}

/* Everything the app needs a label for, from the app's own words. */
/* Sections asked for by the founder on 2026-12-30. Their tiles stay out of the
   app until a published listing is filed under them. */
const SECTIONS = [
  ["disability", "Disability services", "Servicios para personas con discapacidad", "Help with benefits, rights, equipment, and independent living.", "Ayuda con beneficios, derechos, equipo y vida independiente."],
  ["autism", "Autism & special needs", "Autismo y necesidades especiales", "Evaluations, therapy, school support, and help for families.", "Evaluaciones, terapia, apoyo escolar y ayuda para familias."],
  ["foster", "Foster youth & families", "Jóvenes y familias de crianza", "For children and young adults in foster care, and the people caring for them.", "Para niños y jóvenes en cuidado de crianza y quienes los cuidan."],
];

export function categoryRows({ data, i18n }) {
  const label = (keys) => {
    for (const k of keys) if (i18n.en[k] && i18n.es[k]) return [i18n.en[k], i18n.es[k]];
    throw new Error("No English and Spanish label for " + keys[0]);
  };
  const KEYS = {
    type: (x) => ["tag_" + x], home: (x) => ["cat_" + x, "t_" + x], reentry: (x) => ["t_" + x, "tag_" + x],
    youth: (x) => ["yt_" + x], life: (x) => ["ls_" + x], senior: (x) => ["st_" + x], lgbtq: (x) => ["lg_" + x],
    library: (x) => ["lb_" + x], transport: (x) => ["tt_" + x], job: (x) => ["jb_" + x],
  };
  const EXTRA = {
    home: ["housing", "food", "clothing", "transport", "docs", "health", "youth", "lifeskills", "seniors", "lgbtq", "jobs", "library"],
    reentry: ["housing", "employment", "iddocs", "legal", "transport", "education", "wraparound", "family", "clothing", "food", "health", "safety"],
    youth: ["kids", "school", "teens", "jobs", "housing", "food", "safety", "lgbtq", "family"],
    life: ["money", "school", "career", "digital", "parenting"],
    senior: ["home", "meals", "health", "benefits", "transport", "housing", "legal", "social", "reentry"],
    lgbtq: ["health", "trans", "youth", "seniors", "housing", "safety"],
    library: ["wifi", "computers", "borrow", "card", "classes", "reentry"],
    transport: ["transit", "fares", "medical", "accessible", "local", "micro"],
    job: ["certs", "training", "fairchance", "youth"],
  };
  const CALL_ORDER = { housing: 1, food: 2, health: 3, docs: 4 };
  const ids = Object.fromEntries(Object.keys(KEYS).map((k) => [k, new Set(EXTRA[k] || [])]));
  data.orgs.forEach((o) => {
    ids.type.add(o.tag);
    LISTS.forEach(([field, , kind]) => (o[field] || []).forEach((x) => ids[kind].add(x)));
  });
  const rows = Object.entries(ids).flatMap(([kind, set]) => [...set].map((id) => {
    const [label_en, label_es] = label(KEYS[kind](id));
    return { kind, id, label_en, label_es, call_order: kind === "home" ? CALL_ORDER[id] ?? null : null, intro_en: "", intro_es: "", sort_order: 100 };
  }));
  SECTIONS.forEach(([id, label_en, label_es, intro_en, intro_es], i) =>
    rows.push({ kind: "section", id, label_en, label_es, call_order: null, intro_en, intro_es, sort_order: (i + 1) * 10 }));
  return rows;
}

export function areaRows({ geo }) {
  return Object.entries(geo.AREAS).map(([id, a]) => ({ id, label_en: a.en, label_es: a.es, lat: a.p[0], lng: a.p[1] }));
}

export function zipRows({ geo }) {
  const pad = (n) => String(n).padStart(5, "0");
  const rows = new Map(), add = (from, to, area) => {
    const key = from + "-" + to;
    if (!rows.has(key)) rows.set(key, { zip_from: from, zip_to: to, area_id: area === "none" ? null : area });
  };
  for (const list of [geo.ZIPS, geo.SOCAL_ZIPS])
    for (const [area, zips] of Object.entries(list)) zips.trim().split(/\s+/).forEach((z) => add(z, z, area));
  for (const list of [geo.SOCAL_RANGES, geo.RANGES]) list.forEach(([a, b, area]) => add(pad(a), pad(b), area));
  return [...rows.values()];
}

/* ---------- SQL text ---------- */
const JSON_COLUMNS = new Set(["social"]);
export function lit(v, column) {
  if (v === null || v === undefined) return "null";
  if (JSON_COLUMNS.has(column)) return str(JSON.stringify(v)) + "::jsonb";
  if (Array.isArray(v)) return v.length ? "array[" + v.map(str).join(",") + "]::text[]" : "'{}'";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") { if (!Number.isFinite(v)) throw new Error("Bad number in " + column); return String(v); }
  return str(v);
}
function str(v) {
  const s = String(v).replace(/\u0000/g, "").replace(/'/g, "''");
  /* E'' only when there is a backslash, so the result never depends on a
     database setting. */
  return s.includes("\\") ? "E'" + s.replace(/\\/g, "\\\\") + "'" : "'" + s + "'";
}
export function insertSql(table, rows, conflict) {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  return `insert into public.${table} (${cols.join(", ")}) values\n` +
    rows.map((r) => "  (" + cols.map((c) => lit(r[c], c)).join(", ") + ")").join(",\n") + "\n" + conflict + ";\n";
}
