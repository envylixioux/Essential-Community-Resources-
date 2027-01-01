/*
 * Connect LA — feedback relay
 * ------------------------------------------------------------------
 * Receives the three things people can send from the app:
 *   feedback — stars for the app, "did you find what you needed", a comment
 *   rating   — was this one listing helpful, and a note
 *   report   — "Report an issue" on a listing (wrong phone, closed, unsafe, …)
 *
 * They go to the Connect LA database in Supabase (supabase/pilot/
 * 03_feedback.sql), where visitors can send but never read. If Supabase is not
 * set up but Airtable is, they go to Airtable instead, as before.
 *
 * Only what the person typed or tapped is passed on: no IP address, no user
 * agent, no location, no cookies. Netlify's own request logs are outside our
 * control; nothing here adds to them.
 *
 * Spam: requests must come from our own site, a hidden field that only robots
 * fill in is dropped quietly, and the database limits how many messages it
 * takes in an hour. Nobody is tracked to do this.
 *
 * Environment variables (Netlify → Project configuration → Environment):
 *   SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY   the same two directory.mjs uses
 *   ALLOWED_ORIGINS   optional, comma-separated, for extra addresses
 *   RESEND_API_KEY, ALERT_EMAIL   optional: email ALERT_EMAIL when a problem
 *                     report, an app rating or an unhappy or commented listing
 *                     rating is saved. ALERT_FROM changes the sender.
 *   AIRTABLE_TOKEN, AIRTABLE_BASE_ID, AIRTABLE_FEEDBACK_TABLE   only if
 *                     Airtable is used instead. See guides/feedback-setup.md
 */
import { isSecretKey } from "./directory.mjs";

const KINDS = { rating: "Rating", feedback: "App feedback", report: "Issue report" };
const MAX_BODY = 8000;

function str(v, max) {
  return String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
}

function json(status, body, origin) {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (origin) { headers["Access-Control-Allow-Origin"] = origin; headers["Vary"] = "Origin"; }
  return new Response(JSON.stringify(body), { status, headers });
}

function originAllowed(req) {
  const origin = req.headers.get("origin") || "";
  const list = (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  /* Browsers always name the site on a POST. Our own address is always fine,
     so a test copy works without being listed. */
  return { ok: !!origin && (origin === new URL(req.url).origin || list.includes(origin)), origin };
}

const ISSUES = ["phone", "address", "closed", "full", "unsafe", "employment", "eligibility", "website", "other"];
const OLD_STARS = { up: 5, down: 2 };
const ABOUT = { resource: "resource", employer: "employer", right: "right", missing: "missing" };

/* One message → the table and columns it belongs in. Returns null when the
   message makes no sense. Anything not named here is dropped. */
export function rowFor(kind, b) {
  const ref = str(b.ref || b.id, 40).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (ref.length < 8) return null;
  const base = { ref, lang: /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(b.lang || "") ? b.lang : "en" };
  const id = str(b.resource_id, 80), idOk = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(id);
  if (kind === "feedback") {
    const stars = Number.isInteger(b.stars) ? b.stars : OLD_STARS[b.rating];
    if (!(stars >= 1 && stars <= 5)) return null;
    const row = { ...base, stars, comment: str(b.note, 500) };
    if (["yes", "some", "no"].includes(b.found)) row.found = b.found;
    return ["app_ratings", row];
  }
  if (kind === "rating") {
    if (!idOk || (b.rating !== "up" && b.rating !== "down")) return null;
    return ["listing_ratings", { ...base, resource_id: id, helpful: b.rating === "up", comment: str(b.note, 300) }];
  }
  const about = ABOUT[b.resource_type] || "resource", details = str(b.description, 500);
  if (about === "missing") return details ? ["listing_reports", { ...base, about, issue: "missing", details }] : null;
  if (!idOk) return null;
  return ["listing_reports", { ...base, about, resource_id: id, issue: ISSUES.includes(b.issue) ? b.issue : "other", details }];
}

async function saveToSupabase(url, key, kind, b) {
  const target = rowFor(kind, b);
  if (!target) return 400;
  const res = await fetch(`${url}/rest/v1/${target[0]}`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(target[1]),
    signal: AbortSignal.timeout(8000)
  }).catch(() => null);
  if (!res) return 502;
  if (res.ok) { await sendAlert(kind, b); return 200; }
  const err = await res.json().catch(() => ({}));
  if (err.code === "23505") return 200;               // already have it: a resend
  if (err.hint === "try_later") return 429;
  if (/^(22|23)/.test(err.code || "")) return 400;    // will never fit: do not retry
  console.error("feedback write failed", res.status, err.code || "");
  return 502;
}

/* The email for one saved message, or null when there is nothing to act on.
   It carries only what is saved, plus the listing's name so it can be read
   at a glance. Plain text, so nothing a visitor types can become a link button
   or markup. */
/* The same removal the database applies to rating comments, which the email
   would otherwise bypass. Reports keep numbers: the right phone is the point. */
function scrub(v) {
  return v.replace(/[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}/gi, "[removed]")
    .replace(/(\+?1[\s.-]*)?\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}/g, "[removed]");
}

export function alertFor(kind, b) {
  const target = rowFor(kind, b);
  if (!target) return null;
  const [table, row] = target;
  if (row.comment) row.comment = scrub(row.comment);
  const name = str(b.resource_name, 120).replace(/\s+/g, " ");
  const listing = name || row.resource_id || "";
  let subject, lines;
  if (table === "listing_reports") {
    const urgent = row.issue === "unsafe" || row.issue === "closed";
    subject = `${urgent ? "URGENT " : ""}Connect LA report: ${row.issue}${listing ? " - " + listing : ""}`;
    lines = [["Listing", listing], ["Listing ID", row.resource_id], ["Problem", row.issue], ["Details", row.details]];
  } else if (table === "listing_ratings") {
    if (row.helpful && !row.comment) return null;
    subject = `Connect LA: listing ${row.helpful ? "comment" : "not helpful"}${listing ? " - " + listing : ""}`;
    lines = [["Listing", listing], ["Listing ID", row.resource_id], ["Helpful", row.helpful ? "Yes" : "No"], ["Comment", row.comment]];
  } else {
    subject = `Connect LA feedback: ${row.stars} of 5 stars`;
    lines = [["Stars", row.stars], ["Found what they needed", row.found], ["Comment", row.comment]];
  }
  const text = lines.filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}: ${v}`).join("\n");
  return { subject, text: `${text}\n\nLanguage: ${row.lang}\nThe saved copy is in Supabase. Check by phone before changing a listing.` };
}

/* The message is already saved, so a failed email never fails the request. */
async function sendAlert(kind, b) {
  const key = (process.env.RESEND_API_KEY || "").trim(), to = (process.env.ALERT_EMAIL || "").trim();
  const mail = key && to ? alertFor(kind, b) : null;
  if (!mail) return;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.ALERT_FROM || "Connect LA <onboarding@resend.dev>", to: [to], ...mail }),
    signal: AbortSignal.timeout(5000)
  }).catch(() => null);
  if (!res || !res.ok) console.error("alert email failed", res ? res.status : "network");
}

function fieldsFor(kind, b) {
  const thumb = b.rating === "up" ? "Helpful" : b.rating === "down" ? (kind === "feedback" ? "Needs work" : "Not helpful") : "";
  const f = {
    "Kind": KINDS[kind],
    "Submitted At": /^\d{4}-\d{2}-\d{2}T/.test(str(b.created_at, 40)) ? str(b.created_at, 40) : new Date().toISOString(),
    "Language": b.lang === "es" ? "Spanish" : !b.lang || b.lang === "en" ? "English" : b.lang,
    "Status": "New",
    "App Record ID": str(b.id, 40)
  };
  if (thumb) f["Rating"] = thumb;
  if (kind === "report") {
    f["Issue Type"] = str(b.issue_type, 80);
    f["Note"] = str(b.description, 2000);
    f["Resource Type"] = str(b.resource_type, 40);
  } else {
    f["Note"] = str(b.note, 2000);
  }
  if (kind !== "feedback") {
    f["Resource ID"] = str(b.resource_id, 80);
    f["Resource Name"] = str(b.resource_name, 200);
  }
  for (const k of Object.keys(f)) if (f[k] === "") delete f[k];
  return f;
}

export default async (req) => {
  const o = originAllowed(req);
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: o.ok ? 204 : 403,
      headers: o.ok && o.origin ? {
        "Access-Control-Allow-Origin": o.origin, "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin"
      } : {}
    });
  }
  if (req.method !== "POST") return json(405, { ok: false, error: "POST only" });
  if (!o.ok) return json(403, { ok: false, error: "origin not allowed" });

  const token = process.env.AIRTABLE_TOKEN, base = process.env.AIRTABLE_BASE_ID;
  const dbUrl = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, ""), dbKey = (process.env.SUPABASE_PUBLISHABLE_KEY || "").trim();
  const useDb = !!dbUrl && !!dbKey && !isSecretKey(dbKey);
  if (!useDb && (!token || !base)) return json(503, { ok: false, error: "not configured" }, o.origin);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, { ok: false, error: "too large" }, o.origin);
  let b;
  try { b = JSON.parse(raw); } catch { return json(400, { ok: false, error: "bad json" }, o.origin); }
  if (!b || typeof b !== "object" || !KINDS[b.kind]) return json(400, { ok: false, error: "unknown kind" }, o.origin);
  /* Hidden from people, so only a robot fills it in. Say yes and save nothing. */
  if (b.leave_empty) return json(200, { ok: true }, o.origin);

  if (useDb) {
    const status = await saveToSupabase(dbUrl, dbKey, b.kind, b);
    const error = { 400: "not accepted", 429: "busy, try later", 502: "could not save" }[status];
    /* "drop" tells the phone not to try the same message again. */
    return json(status, status === 200 ? { ok: true } : { ok: false, error, drop: status === 400 }, o.origin);
  }

  if (b.kind === "feedback" && !b.rating && b.stars) b.rating = b.stars >= 4 ? "up" : "down";
  if (b.kind !== "report" && b.rating !== "up" && b.rating !== "down") return json(400, { ok: false, error: "rating required" }, o.origin);

  const table = process.env.AIRTABLE_FEEDBACK_TABLE || "Community Feedback";
  const res = await fetch(`https://api.airtable.com/v0/${encodeURIComponent(base)}/${encodeURIComponent(table)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ records: [{ fields: fieldsFor(b.kind, b) }], typecast: true })
  }).catch(() => null);

  if (!res || !res.ok) {
    /* Log the status only, never the person's text. */
    console.error("airtable write failed", res ? res.status : "network");
    return json(502, { ok: false, error: "could not save" }, o.origin);
  }
  return json(200, { ok: true }, o.origin);
};

