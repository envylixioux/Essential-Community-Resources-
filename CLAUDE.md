# CLAUDE.md — Quick Connect LA

Project context for Claude Code. Read this before making changes.

## What this is

Quick Connect LA is a mobile-first web app that puts Los Angeles County's essential community resources — food, shelter, ID and document help, employment services, and crisis support — in one place anyone can reach by scanning a QR code, with no app download or account required. It's built for people reentering the community after incarceration and for their neighbors alike, focusing on immediate, same-day needs in English and Spanish.

This is a university group project with a three-week deadline. Prioritize a working, safe, demonstrable app over architectural elegance.

## Who uses it

Someone standing outside a building on a phone with 12% battery, trying to find out whether the food bank is still open and how to get there. Possibly on an older Android. Possibly on a metered connection. Possibly reading in Spanish. Design and code decisions get judged against that person.

## Non-negotiables

These are not preferences. Do not trade them away for convenience.

### 1. Confidential locations

Some resources are domestic violence shelters whose addresses must never be published. Publishing one can get someone killed.

There is a single shared helper:

```ts
canShowLocation(resource: Resource): boolean
```

It returns `false` when `confidential_location` is true, or when `access_type` is `hotline-only` or `online`.

Every component that could render a location must call it. When it returns false:

* No address rendered
* No map pin — the resource is excluded from map data entirely, not hidden with CSS
* No Directions button — removed from the DOM, not disabled
* Show the hotline or phone number with a Call button instead

If you add a new component that displays resource data, wire it to this helper. If you find a code path that bypasses it, that's a bug with the highest priority in the repo.

### 2. No authentication

No login, no signup, no account wall, no email capture before content. An account requirement is a barrier for exactly the people this exists for. If a feature seems to need auth, the feature is wrong.

### 3. Unverified data does not render

Resources only appear when `verified === true`. Reviews only appear when `status === 'approved'`. Submissions never appear until a human moves them into the resources table. Wrong hours are worse than no listing — someone takes two buses to a closed door.

### 4. Accessibility floor

* Tap targets ≥ 44×44px
* Body text ≥ 16px
* Works down to 320px viewport width
* WCAG AA contrast
* Category meaning never conveyed by color alone — always include text
* Labels on every icon button

## Stack

Check `package.json` for what's actually installed before assuming.

The frontend was scaffolded in Lovable and exported to this repo. Expect generated code that is verbose and inconsistently organized. Refactor opportunistically when touching a file; don't launch a cleanup project.

Backend is Supabase (Postgres). If you find Firebase remnants from earlier planning, they're dead code — remove them.

Deployment target is Vercel or Netlify, auto-deploying from `main`.

## Data model

Full annotated schema lives in `firestore-schema.js` at the repo root. It was written for Firestore and the field names there use camelCase; the actual Postgres tables use snake_case. The comments explaining why each field exists are still accurate and worth reading.

Three tables:

* resources — the directory itself. Five categories: `food`, `shelter`, `documents`, `employment`, `crisis`.
* reviews — user reviews, default status `pending`, manually approved.
* submissions — community-suggested resources, default status `pending`, manually promoted into `resources`.

Two fields drive most of the UI logic: `access_type` (walk-in, appointment, hotline-only, online, application) and `confidential_location`. Between them they determine whether a resource has an address, hours, a map presence, or just a phone number.

## Screens

1. Home — search, category filter pills, resource list with computed open/closed status
2. Resource detail — Call and Directions buttons, hours, eligibility, reviews
3. Map — category-colored pins, optional geolocation, nearest three
4. Suggest a resource — public submission form
5. Know your rights — static markdown page on California and LA fair chance hiring law. Content in `know-your-rights.md`. It carries a "not legal advice" notice and a last-reviewed date — keep both.

## Current priorities

Work top down. Ask before reordering.

1. Audit `canShowLocation` coverage. Grep for every place `address`, `latitude`, `longitude`, or a maps URL is referenced. Confirm each is guarded. This is the first task regardless of what else is open.
2. Open/closed calculation. Compute from the `hours` JSON against current time in `America/Los_Angeles`. Handle: closed days, overnight ranges (shelters open 7pm–7am), `open_24_hours`, and missing hours. Do not use the browser's local timezone — a user could be anywhere.
3. Mobile pass on a real device. Not the browser preview. Test one-handed.
4. Spanish fallback behavior. When `name_es` or `description_es` is empty, render the English value. Never render blank.
5. Loading states. Skeletons, not spinners. List renders as soon as resource data arrives — do not block on map or geolocation.
6. QR code. Generate one pointing at the deployed URL for print flyers. A static image is fine; this doesn't need to be dynamic.

## Definition of done for the assignment

* Deployed at a public URL
* At least 40 verified resources across all five categories
* All five screens functional
* EN/ES toggle works throughout
* No address visible for any confidential-location resource, verified by searching the running app
* Repo has a README with setup instructions
* Works on a phone

## Things not to do

* Don't add authentication.
* Don't add analytics or tracking. This app's users have real reasons to not want their resource searches logged.
* Don't scrape resource data from Google Maps or 211 and mark it verified. Verified means a human called and confirmed.
* Don't add DV shelter addresses even if you find them published elsewhere. Other sites being careless isn't permission.
* Don't restructure the database schema without checking with the team — the research group is entering data against it right now.
* Don't upgrade major dependency versions during week three.

## Open questions for the team

Flag these rather than deciding unilaterally:

* Review moderation currently has no admin interface. Someone approves rows by hand in the Supabase dashboard. Is that acceptable for the demo, or is a minimal admin view in scope?
* Distance sorting requires geospatial calculation. If it's slow or inaccurate, is sorting by neighborhood an acceptable fallback?
* Who is the named owner of the "last reviewed" date on the Know Your Rights page after the assignment ends?

---

# Addendum: where the code has moved since the above was written

*Added 2026-09-16. Everything above is the original brief, kept as written. This section records where the code no longer matches it, so the two do not quietly disagree. The non-negotiables above are unchanged and still govern.*

## Categories: nine, not five

The five categories were renamed to plain-need language and three were added later:

| Now | Was |
| --- | --- |
| `emergency-housing` | `shelter` |
| `fair-chance-jobs` | `employment` |
| `docs-and-expungement` | `documents` |
| `food-and-meals` | `food` |
| `health-and-support` | `crisis` |
| `clothing` | (new) |
| `mobile-services` | (new) |
| `family-support` | (new) |
| `faith-based` | (new) |

`resolveCategory()` in `src/lib/categories.ts` still accepts the old names and logs a console warning naming the replacement. Delete that legacy half, and run step 4 of `supabase/migrations/001_category_rename.sql`, once the warnings stop.

`health-and-support` is deliberately broader than the `crisis` category it replaced: free clinics and ongoing counseling sit in it alongside crisis lines. That is only safe because the hotlines strip at the top of the home screen carries the immediate-danger case and is never behind a filter. **Do not remove that strip.**

**Neither migration has been applied to the live database.** Both carry headers explaining which steps are safe to run during data entry. Coordinate with the research group before running either.

## Two categories require a sub-type tag

A `fair-chance-jobs` resource needs `fair_chance_type`, and a `docs-and-expungement` resource needs `service_provided`. A row missing its tag is withheld exactly like an unverified one, in the app and in the Postgres read policy both.

This extends non-negotiable 3 rather than replacing it. "Fair chance employer" is a claim about how someone will be treated when they disclose a record; publishing it untagged sends an applicant to be rejected on our say-so.

## Screens: five, plus what sits above the list

The five screens are all built. The home screen also carries, above the resource list: a hotlines strip, a location indicator with opt-in detection, and a Quick Finder tile grid. Nothing there is behind a menu.

## Priorities 1, 2, 4, 5 and 6 are done

1. The `canShowLocation` audit is a standing test, not a one-time grep. `src/lib/__tests__/locationGuard.test.ts` walks every source file on each run and fails if a file outside a short allowlist reads `.address`, `.latitude`, `.longitude`, or builds a maps URL. Route new code through `LocationBlock` or the helpers in `canShowLocation.ts` rather than adding yourself to the allowlist.
2. Open/closed is computed in `America/Los_Angeles` in `src/lib/hours.ts`, covering closed days, overnight ranges, split ranges, `open_24_hours` and missing hours.
4. Spanish falls back to English through `localizedField()`. It never renders blank.
5. Skeletons, not spinners. The map is lazy-loaded so the list never waits on Leaflet.
6. `npm run qr` writes `public/qr-code.svg` and `.png`.

**Priority 3, the real-device pass, is still owed.** Everything has been verified in Chromium at phone viewports with touch emulation, which is not a thumb on glass.

## Definition of done: what is left

* **Not deployed.** Configs for Vercel and Netlify are in the repo; deploying needs the team's account.
* **No verified resources.** The app ships with clearly-labelled fictional placeholders and shows a sample-data banner whenever they are what is on screen. The 40 real rows need a person to call each organisation. Do not fill this gap by copying another directory.
* Everything else on that list is met, except the real-device pass noted above.

## Two things needing a human

* The LA County ZIP ranges in `src/lib/searchArea.ts` are close but not authoritative. A wrong entry tells a real person we do not serve them when we do. Check them against the county's published list.
* The Know Your Rights last-reviewed date is 2026-09-01 in both language files and still has no named owner.

## Dependency advisories

`npm audit` reports seven. Five are dev-only tooling (vite, vitest, esbuild) and affect the dev server and test runner, not the deployed site. Two are in `react-router` and reach production, but neither applies here: one is an SSR hydration issue and this is a client-only SPA, and the other is an open redirect through `Link`/`useNavigate`, which this app only ever calls with literals or database identifiers, never user input.

Every available fix is a major-version bump, which the rule above rules out for now. Revisit after week three.

---

# Addendum 2: official listings and Southern California (2026-12-02)

## Coverage is now Southern California

`zipArea()` in `docs/index.html` maps ZIPs in LA, Orange, Riverside, San Bernardino, San Diego, Imperial, Ventura, Santa Barbara, San Luis Obispo and Kern counties to rough areas used for distance sorting. Inyo, Mono, Tulare and Kings ZIPs return "not covered". The table was built from USPS ZIP assignments, not an authoritative county list; have a person spot-check edge ZIPs (the same caveat as the LA ranges above).

## Official listings (`docs/data/official.json`)

`tools/import-official.mjs` pulls America's Job Centers of California (WorkSource / AJCC) and reentry programs from CareerOneStop (U.S. Department of Labor) and writes `docs/data/official.json`. `.github/workflows/import-official.yml` runs it every Monday and on demand. It needs repository secrets `COS_USER_ID` and `COS_TOKEN` from a free CareerOneStop web services registration.

Team decision (2026-12-02): these show without a verification call, labelled "Official listing · Call ahead to confirm hours" plus the source and date. They never get the "Human verified" check. That is a deliberate, scoped exception to non-negotiable 3 for government sources only; nonprofit data scraped from directories still does not render unverified.

Guards: the importer drops anything outside the SoCal box, closed or invalid centers, records with no phone or website, and anything whose name suggests a confidential location (domestic violence, safe house). Reentry program addresses render as "Address not yet confirmed". The app re-sanitizes every field on load and skips any listing whose phone matches a hand-entered one.

They are kept out of `orgs()` so curated lists stay short. They appear on `#/centers` (sorted by ZIP, which never leaves the phone), as the three nearest job centers on the Map page, and in Saved.

## Added 2026-12-02 (later): flyer resources and the Jobs & Training section

- 48 listings from six community flyers, all `verified: false`: 14 L.A. Care & Blue Shield Promise Community Resource Centers (free CPR card, Medi-Cal help, court-ordered classes), 5 Gracelight Community Health centers, 15 mental health entries (DMH ACCESS line, county clinics, psychiatric hospitals), A Step To Freedom, 3 health-plan ride lines, 10 guard card schools. Each listing's `notes` records where the flyer was wrong or out of date. A Step To Freedom's housing sites are deliberately unpublished (`addressMode: "none"`).
- Cards can carry `social: [{kind, url}]` (Instagram, Facebook, YouTube, TikTok, LinkedIn, X; https only, max 3) and `cprLink`.
- `#/jobs` (Jobs & Training) is a `GROUPS` page. Topics come from `jobTopicsOf()`: explicit `jobTopics`, plus `fairchance` for reentry orgs with the employment tile, `youth` for youth job listings, `training` for career/education listings. It links to `#/centers` and `#/work`. `cat_jobs` now reads "Jobs & Training".

# Addendum 3: Connect LA 2.0 pilot readiness (2026-12-02, founder-approved plan)

Branching: `main` = production (connectlaapp.netlify.app), `development` = testing. Work lands on `development`; production only by founder-approved merge. Each production deploy costs Netlify credits (15 of 300/month on Free).

- **Analytics (founder approved, replaces the "no analytics" rule above):** `AN` in `docs/index.html` posts straight to PostHog's capture API — no PostHog script, no cookies, anonymous (`$process_person_profile: false`, `$geoip_disable: true`), per-tab id in sessionStorage only. Off unless `CLA_CONFIG.analytics` has a `phc_` token for the current host (production token only on `productionHost`), and off for Global Privacy Control / Do Not Track. Only events and properties in `AN_ALLOW` are sent, as short lowercase codes. Never add ZIP codes, search text, AI chats, names or phone numbers. Safety / private-address listings send `category: "safety"` only (`anRes()`).
- **Pilot:** `CLA_CONFIG.pilot = true` shows the Community Pilot banner (new dismiss key). QR: `docs/qr/homeboy-pilot.svg|png` → `/?utm_source=homeboy_industries&utm_medium=qr&utm_campaign=community_pilot`; the app sends the utm values once in `session_started`, then strips the query from the address bar.
- **Home order:** banner, logo (35% smaller), ZIP, Help Me Now, categories, AI assistant, saved. `#/help` = emergencies (911, 988, DV) then same-day community help; no Ask button there.
- **Feedback (replaced 2026-12-30, see Addendum 4):** "Was Connect LA easy to use?" appears inline once per session after two meaningful actions, never on Safety/Help/Ask/About; reasons after thumbs down; always available at `#/feedback` (footer link). Counted in analytics when on; otherwise sent through the Airtable relay.
- Cards gained Share (native share, else copy) and Saved gained "Clear all saved" (two taps).
- Home screen renders at full size (the old 80% zoom put text under 16px). Logo 112px.
- The assistant is labelled "Connect LA Assistant — automated resource guide, not a live person" (EN/ES): it runs on-device rules over the directory and calls no AI model (`askEndpoint` is empty on production).
- Employers: 116 "Community Reported" employers from a printed felon-friendly list (`cemp()`), shown after the 31 confirmed second-chance employers under "Also on community job lists (not confirmed)", with no check mark, their own note, and a web-search careers link instead of an unchecked URL. Closed companies, duplicates and chains with no SoCal presence were left out (see the comment above the list).

# Addendum 4: live directory and pilot back end (2026-12-30)

- **Directory:** `supabase/pilot/01_schema.sql` + `02_seed.sql` are the live app's database. `supabase/schema.sql` and `supabase/migrations/` belong to the archived React version; never run both. The app calls `netlify/functions/directory.mjs`, which reads Supabase with the publishable key. The app falls back to the last good copy on the phone, then to the list in `docs/index.html`. Setup: `guides/database-setup.md`.
- **After editing listings in `docs/index.html`** run `npm run seed` and bump `builtOn`; a test fails if the seed is stale.
- **"Human verified" needs a status and a date.** The app and the database both enforce it. `official: "gov"` + `sourceLabel` marks a government agency's own program: source label and "Call ahead", never "Human verified". Do not put "human verified" back in the tagline or About text while listings are unverified.
- **Sections and events come from the database.** A `categories` row with `kind = 'section'` adds a page; `event_ends_at` takes a dated item off every list when it passes. Do not hard-code new sections. The report form asks for no contact details; keep it that way.
- **Never public:** contact people, emails, internal notes, who added a row. They live only in Supabase columns the public role cannot read. This repository is public, so Airtable exports, import SQL and backups stay out of it.
- **Analytics:** `qr_scanned` and a per-tab `site` label count scans and clicks by location. Safety events go out with no `site` and a one-time id. Measures: `guides/pilot-measures.md`.
- **Privacy statement:** `#/privacy`, English and Spanish. If what the app does changes, change it in the same commit.
- **Scheduled workflows** (`import-official.yml`, `weekly-backup.yml`) only run once they are on `main`.
- **Tests:** `npm run test:backend`. The database tests need a throwaway Postgres and `TEST_DATABASE`; CI provides one.
- **Ratings and reports:** `supabase/pilot/03_feedback.sql` + `netlify/functions/report.mjs`. Visitors can insert named columns and nothing else; never grant select. One form, `rateAppHTML()`, on `#/feedback`, About, and at the foot of a page once per session. Two "closed" or "unsafe" reports from different hours set `resources.recheck_since`, which shows "Being verified"; a report never edits or hides a listing. Keep limits global: no per-person counting. Guide: `guides/feedback-setup.md`.
- **More languages:** `docs/lang/` holds Traditional Chinese, Eastern Armenian, Korean and Tagalog as drafts, and fills Spanish gaps. A language shows on the live app only when `docs/lang/index.json` has `show: true` and a `checkedOn` date; set those only after a fluent person has checked it and the founder agrees. Listing text is matched by its exact English, so a changed line shows in English until it is translated again. New interface text needs English and Spanish in the same commit. Guide: `guides/languages.md`.
