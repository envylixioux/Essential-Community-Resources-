/*
 * Connect LA — feedback relay
 * ------------------------------------------------------------------
 * Receives the three kinds of feedback the app collects and writes each
 * one as a row in the team's Airtable base:
 *   rating   — thumbs up/down + note on one resource
 *   feedback — thumbs up/down + note on the app as a whole
 *   report   — "Report an issue" on a resource (wrong phone, closed, …)
 *
 * The app tells people their rating is anonymous. So this function stores
 * only what the person typed or tapped: no IP address, no user agent, no
 * location, no cookies. Netlify's own request logs are outside our control;
 * nothing here adds to them.
 *
 * Environment variables (Netlify → Site configuration → Environment):
 *   AIRTABLE_TOKEN           personal access token, scope data.records:write,
 *                            access limited to the Connect LA base
 *   AIRTABLE_BASE_ID         e.g. appXXXXXXXXXXXXXX
 *   AIRTABLE_FEEDBACK_TABLE  optional, default "Community Feedback"
 *   ALLOWED_ORIGINS          optional, comma-separated, e.g.
 *                            https://connectlaapp.netlify.app
 *
 * Setup, including the table's columns: guides/feedback-setup.md
 */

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
  if (!origin) return { ok: true, origin: "" };            // same-origin form posts may omit it
  if (!list.length) {
    /* No list set: accept the site's own origin only. */
    const self = new URL(req.url).origin;
    return { ok: origin === self, origin };
  }
  return { ok: list.includes(origin), origin };
}

function fieldsFor(kind, b) {
  const thumb = b.rating === "up" ? "Helpful" : b.rating === "down" ? (kind === "feedback" ? "Needs work" : "Not helpful") : "";
  const f = {
    "Kind": KINDS[kind],
    "Submitted At": /^\d{4}-\d{2}-\d{2}T/.test(str(b.created_at, 40)) ? str(b.created_at, 40) : new Date().toISOString(),
    "Language": b.lang === "es" ? "Spanish" : "English",
    "Status": "New",
    "App Record ID": str(b.id, 40)
  };
  if (thumb) f["Rating"] = thumb;
  if (kind === "report") {
    f["Issue Type"] = str(b.issue_type, 80);
    f["Note"] = str(b.description, 2000);
    f["Contact (optional)"] = str(b.contact_optional, 200);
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
  if (!token || !base) return json(503, { ok: false, error: "not configured" }, o.origin);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, { ok: false, error: "too large" }, o.origin);
  let b;
  try { b = JSON.parse(raw); } catch { return json(400, { ok: false, error: "bad json" }, o.origin); }
  if (!b || typeof b !== "object" || !KINDS[b.kind]) return json(400, { ok: false, error: "unknown kind" }, o.origin);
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

