#!/usr/bin/env node
/*
 * Connect LA — official-source importer
 * ------------------------------------------------------------------
 * Pulls public listings from government APIs and writes them to
 * docs/data/official.json, which the app loads after it has drawn the
 * page. Runs weekly from .github/workflows/import-official.yml.
 *
 * Why a scheduled import and not live API calls from the phone:
 *   - The CareerOneStop token must stay secret; it cannot ship in a page.
 *   - Nobody's search or ZIP code is sent to a third party. The phone
 *     only ever asks our own site for one static file.
 *   - It works on a weak connection: one small file, cached.
 *
 * Sources (both U.S. Department of Labor, CareerOneStop):
 *   ajc     — America's Job Centers of California (AJCC). In the City of
 *             LA these are the WorkSource Centers; in LA County, the
 *             America's Job Centers of California run by DEO.
 *   reentry — CareerOneStop ReEntry Program Finder.
 *
 * These listings are NOT "verified" in Connect LA's sense (a team member
 * called them). The app shows them with an "Official listing · call ahead"
 * label, never the "Human verified" check. A team member can still call
 * one and mark it verified from Admin Tools.
 *
 * Env:
 *   COS_USER_ID  CareerOneStop web services UserID
 *   COS_TOKEN    CareerOneStop web services API token
 *
 * Usage:
 *   node tools/import-official.mjs                 # fetch live, write file
 *   node tools/import-official.mjs --from ajc.json --from-reentry re.json
 *                                                  # offline, from saved responses
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(arg("--out") || resolve(ROOT, "docs/data/official.json"));

/* Southern California: Los Angeles, Orange, Riverside, San Bernardino,
   San Diego, Imperial, Ventura, Santa Barbara, San Luis Obispo, Kern.
   ZIPs 90000–93599, inside a box that stops short of Tulare, Kings,
   Fresno and Inyo counties (all north of 35.8°). */
const BOX = { latMin: 32.5, latMax: 35.8, lngMin: -121.0, lngMax: -114.1 };

/* Never import anything that looks like a confidential-location service.
   Domestic-violence shelters and safe houses are entered by hand, with
   addressMode "private", or not at all. */
const CONFIDENTIAL = /domestic|violence|\bdv\b|safe ?house|shelter for (women|survivors)|battered|trafficking survivor/i;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : "";
}

async function cos(path) {
  const user = process.env.COS_USER_ID, token = process.env.COS_TOKEN;
  if (!user || !token) throw new Error("Set COS_USER_ID and COS_TOKEN (CareerOneStop web services registration).");
  const url = `https://api.careeronestop.org/v1/${path}/${encodeURIComponent(user)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

async function load(kind) {
  const file = arg(kind === "ajc" ? "--from" : "--from-reentry");
  if (file) return JSON.parse(await readFile(file, "utf8"));
  return cos(kind === "ajc" ? "ajcfinder" : "reentryprogramfinder");
}

const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const digits = (s) => clean(s).replace(/\D/g, "");

function phone(s) {
  const d = digits(s).replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : "";
}

function website(s) {
  let u = clean(s);
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const p = new URL(u);
    return p.protocol === "https:" || p.protocol === "http:" ? p.href : "";
  } catch { return ""; }
}

/* CareerOneStop dates arrive as "3/14/2024 12:00:00 AM" or ISO. */
function isoDate(s) {
  const v = clean(s);
  if (!v) return "";
  const m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  const d = new Date(v);
  return isNaN(d) ? "" : d.toISOString().slice(0, 10);
}

function inSoCal(r) {
  if (clean(r.StateAbbr).toUpperCase() !== "CA") return false;
  const zip = digits(r.Zip).slice(0, 5), n = +zip;
  if (!(n >= 90000 && n <= 93599)) return false;
  const lat = +r.Latitude, lng = +r.Longitude;
  if (!isFinite(lat) || !isFinite(lng) || (lat === 0 && lng === 0)) return false;
  return lat >= BOX.latMin && lat <= BOX.latMax && lng >= BOX.lngMin && lng <= BOX.lngMax;
}

function isOpen(r) {
  if (String(r.IsValid) === "0") return false;
  if (clean(r.CenterIsOpen).toUpperCase() === "N") return false;
  if (/closed|inactive/i.test(clean(r.CenterStatus))) return false;
  return true;
}

function toOrg(r, kind, retrieved) {
  const name = clean(r.Name);
  const address = [clean(r.Address1), clean(r.Address2)].filter(Boolean).join(", ");
  const zip = digits(r.Zip).slice(0, 5);
  const full = address ? `${address}, ${clean(r.City)}, CA ${zip}` : "";
  const hours = clean(r.OpenHour);
  const type = clean(r.ProgramType);
  return {
    id: `cos-${kind}-${clean(r.ID)}`,
    name,
    official: kind,
    programType: type,
    phone: phone(r.Phone),
    website: website(r.WebSiteUrl),
    address: full,
    city: clean(r.City),
    zip,
    /* AJCCs are public government offices. Reentry program addresses come
       from providers' own filings and are shown with "Address not yet
       confirmed" until a team member calls. */
    addressMode: full ? (kind === "ajc" ? "shown" : "unconfirmed") : "none",
    lat: Math.round(+r.Latitude * 1000) / 1000,
    lng: Math.round(+r.Longitude * 1000) / 1000,
    hours: hours ? { en: hours, es: hours } : null,
    sourceUpdated: isoDate(r.LastUpdated),
    verified: false
  };
}

async function main() {
  const retrieved = new Date().toISOString().slice(0, 10);
  const sources = [];
  const orgs = [];
  const seen = new Set();
  const report = {};

  for (const kind of ["ajc", "reentry"]) {
    let body;
    try { body = await load(kind); }
    catch (e) {
      console.error(`! ${kind}: ${e.message}`);
      report[kind] = { error: e.message };
      continue;
    }
    const list = body.OneStopCenterList || body.ReEntryProgramList || [];
    let kept = 0, skipped = { outside: 0, closed: 0, confidential: 0, dup: 0, nocontact: 0 };
    for (const r of list) {
      if (!inSoCal(r)) { skipped.outside++; continue; }
      if (!isOpen(r)) { skipped.closed++; continue; }
      if (CONFIDENTIAL.test(clean(r.Name))) { skipped.confidential++; continue; }
      const o = toOrg(r, kind, retrieved);
      if (!o.phone && !o.website) { skipped.nocontact++; continue; }
      /* The reentry finder also returns job centers. Keep one copy. */
      const key = (o.name + "|" + o.zip).toLowerCase().replace(/[^a-z0-9|]/g, "");
      if (seen.has(key)) { skipped.dup++; continue; }
      seen.add(key);
      orgs.push(o); kept++;
    }
    report[kind] = { received: list.length, kept, skipped };
    sources.push({
      id: kind,
      name: "CareerOneStop, U.S. Department of Labor",
      url: kind === "ajc"
        ? "https://www.careeronestop.org/LocalHelp/AmericanJobCenters/find-american-job-centers.aspx"
        : "https://www.careeronestop.org/ReEntry/default.aspx",
      retrieved
    });
  }

  if (!orgs.length) {
    console.error("No listings imported; leaving the existing file alone.");
    console.error(JSON.stringify(report, null, 2));
    process.exit(1);
  }

  orgs.sort((a, b) => a.official.localeCompare(b.official) || a.name.localeCompare(b.name));
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify({ generated: retrieved, sources, orgs }, null, 1) + "\n");
  console.log(JSON.stringify(report, null, 2));
  console.log(`Wrote ${orgs.length} listings to ${OUT}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
