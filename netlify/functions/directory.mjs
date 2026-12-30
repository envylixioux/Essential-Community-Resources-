/*
 * Connect LA — live directory
 * ------------------------------------------------------------------
 * Reads the published listings from Supabase and hands them to the app as one
 * file. Phones talk only to our own site, so Supabase never sees a visitor,
 * and Netlify's cache means the database is asked a few times an hour at most.
 *
 * The request carries no ZIP code, no search and no id: everybody gets the
 * same list, and the phone does the searching.
 *
 * Environment variables (Netlify → Project configuration → Environment):
 *   SUPABASE_URL              https://<project ref>.supabase.co
 *   SUPABASE_PUBLISHABLE_KEY  the publishable key (sb_publishable_…). It can
 *                             only read published listings. Never put the
 *                             secret key here; this function refuses it.
 *
 * Until both are set it answers 503 and the app uses its built-in list.
 * Setup: guides/database-setup.md
 */

/* Must match the columns granted to the public role in 01_schema.sql and
   03_feedback.sql. */
export const COLUMNS = [
  "id", "name", "type", "home_categories", "is_reentry", "is_lgbtq", "reentry_topics", "youth_topics", "life_topics",
  "senior_topics", "lgbtq_topics", "library_topics", "transport_topics", "transport_areas", "job_topics", "start_here_on",
  "phone", "phone_note_en", "phone_note_es", "website", "social", "signup_url", "address_mode", "address", "zip", "lat", "lng",
  "hours_en", "hours_es", "description_en", "description_es", "eligibility", "cost", "languages",
  "verification_status", "last_verified_on", "details_checked_on", "source_label", "source_url",
  "sections", "event_starts_at", "event_ends_at", "recheck_since", "updated_at"
];
const MAX_ROWS = 1000;

const pair = (en, es) => (en ? { en, es: es || en } : null);

export function toApp(r) {
  const place = r.address_mode === "shown" || r.address_mode === "unconfirmed";
  const o = {
    id: r.id, name: r.name, tag: r.type, reentry: r.is_reentry, lgbtq: r.is_lgbtq,
    homeCats: r.home_categories, reentryTiles: r.reentry_topics, youthTopics: r.youth_topics, lifeTopics: r.life_topics,
    seniorTopics: r.senior_topics, lgbtqTopics: r.lgbtq_topics, libTopics: r.library_topics,
    transitTopics: r.transport_topics, transitAreas: r.transport_areas, jobTopics: r.job_topics,
    phone: r.phone, phoneNote: pair(r.phone_note_en, r.phone_note_es), website: r.website, social: r.social, cprLink: r.signup_url,
    addressMode: r.address_mode, address: place ? r.address : "", zip: r.address_mode === "private" ? "" : r.zip,
    lat: place ? r.lat : null, lng: place ? r.lng : null,
    hours: pair(r.hours_en, r.hours_es), desc: pair(r.description_en, r.description_es),
    eligibility: r.eligibility, cost: r.cost, languages: r.languages,
    status: r.verification_status, verifiedOn: r.last_verified_on, checkedOn: r.details_checked_on, source: r.source_label, sourceUrl: r.source_url,
    recheck: !!r.recheck_since,
    sections: r.sections, eventStart: r.event_starts_at, eventEnd: r.event_ends_at
  };
  /* Two people said it is closed or unsafe: back to "Being verified" until the
     team has checked. */
  if (o.recheck && o.status === "verified") { o.status = "being_verified"; delete o.verifiedOn; }
  const START = { seniors: "start", youth: "youthStart", lgbtq: "lgbtqStart", transport: "transitStart", library: "libStart" };
  (r.start_here_on || []).forEach((p) => { if (START[p]) o[START[p]] = true; });
  /* Leave empty fields out: a third less to download on a slow connection. */
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (v === null || v === "" || v === false || (Array.isArray(v) && !v.length)) delete o[k];
  }
  return o;
}

/* The secret key would skip every read rule. Refuse it, old style or new. */
export function isSecretKey(key) {
  if (/^sb_secret_/.test(key)) return true;
  const body = key.split(".")[1];
  if (!body) return false;
  try { return JSON.parse(Buffer.from(body, "base64url").toString("utf8")).role !== "anon"; } catch { return true; }
}

function answer(status, body, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers }
  });
}

export default async (req) => {
  if (req.method !== "GET" && req.method !== "HEAD") return answer(405, { error: "GET only" });

  const base = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_PUBLISHABLE_KEY || "").trim();
  if (!base || !key) return answer(503, { error: "not configured" });
  if (isSecretKey(key)) {
    console.error("SUPABASE_PUBLISHABLE_KEY holds a secret key. Replace it with the publishable key and rotate the secret.");
    return answer(503, { error: "not configured" });
  }

  const read = async (path) => {
    /* The publishable key goes on the apikey header only. */
    const res = await fetch(base + "/rest/v1/" + path, { headers: { apikey: key }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(path.split("?")[0] + " HTTP " + res.status);
    return res.json();
  };

  try {
    const [rows, zips, cats] = await Promise.all([
      read(`resources?select=${COLUMNS.join(",")}&published=is.true&order=name.asc&limit=${MAX_ROWS}`),
      read("zip_codes?select=zip_from,zip_to,area_id&order=zip_from.asc,zip_to.asc&limit=" + MAX_ROWS),
      read("categories?select=kind,id,label_en,label_es,intro_en,intro_es,sort_order&kind=in.(type,section)&order=sort_order.asc,id.asc&limit=" + MAX_ROWS)
    ]);
    if (!Array.isArray(rows) || !rows.length) throw new Error("no published listings");
    if (rows.length === MAX_ROWS) console.warn("Reached " + MAX_ROWS + " listings; some may be missing. Add paging.");
    const updated = rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), "");
    return answer(200, {
      version: 1,
      /* Count and ZIP rows are part of the stamp, so hiding a listing also
         reads as a change. */
      updated: updated + "/" + rows.length + "/" + zips.length + "/" + cats.map((c) => c.id + c.label_en.length + c.label_es.length + c.intro_en.length).join(""),
      orgs: rows.map(toApp),
      sections: cats.filter((c) => c.kind === "section").map((c) => ({ id: c.id, label: pair(c.label_en, c.label_es), intro: pair(c.intro_en, c.intro_es) })),
      types: Object.fromEntries(cats.filter((c) => c.kind === "type").map((c) => [c.id, pair(c.label_en, c.label_es)])),
      zips: zips.map((z) => [z.zip_from, z.zip_to, z.area_id])
    }, {
      "Cache-Control": "public, max-age=0, must-revalidate",
      /* Edits show within about 15 minutes. If the database is asleep, the
         last list keeps being served for up to a day. */
      "Netlify-CDN-Cache-Control": "public, durable, max-age=900, stale-while-revalidate=86400"
    });
  } catch (e) {
    console.error("directory read failed:", e && e.message);
    return answer(502, { error: "directory unavailable" });
  }
};
