# Community feedback → Airtable

Ratings ("Was this helpful?"), app feedback (About page) and "Report an issue" now go to the team's Airtable base, so feedback from community testers (including the Homeboy pilot) reaches the team instead of staying on each tester's phone.

How it flows: phone → `/.netlify/functions/report` (on our own site) → Airtable table **Community Feedback**. No IP address, device details, location or cookies are stored. If the phone is offline or the relay is down, the record stays on the phone and is retried the next time the app opens (up to 30 days).

## 1. Airtable table (5 minutes)

1. Open the Connect LA base. **Add or import → CSV file** → upload `guides/community-feedback-template.csv`. Name the table `Community Feedback`.
2. Delete the sample row.
3. Set field types (the import makes everything text):
   - **Kind**: single select (Rating, App feedback, Issue report)
   - **Rating**: single select (Helpful, Not helpful, Needs work)
   - **Status**: single select (New, Reviewed, Fixed, Won't fix)
   - **Submitted At**: date with time
   - **Note**: long text
   - everything else: single line text

   New select options are added automatically if the app sends one you haven't made yet.
4. Optional: **Automations → When a record is created → Send email** to the team, so nobody has to check the table.

## 2. Airtable token

airtable.com/create/tokens → new token:
- Scope: `data.records:write`
- Access: only the Connect LA base

Copy it once; Airtable won't show it again. Treat it like a password: it goes in Netlify only, never in the app or in GitHub.

## 3. Netlify

Site **connectlaapp** → Site configuration → Environment variables:

| Name | Value |
| --- | --- |
| `AIRTABLE_TOKEN` | the token from step 2 |
| `AIRTABLE_BASE_ID` | the base ID (starts with `app`; it's in the base's URL) |
| `ALLOWED_ORIGINS` | `https://connectlaapp.netlify.app` (add your custom domain too, if you get one) |

Functions only deploy when Netlify builds from the GitHub repo (or the Netlify CLI). A drag-and-drop upload of the folder does **not** deploy them. Under Site configuration → Build & deploy, link the repo `envylixioux/Essential-Community-Resources-`, branch `main`. `netlify.toml` already says to publish `docs/` and where the function lives.

## 4. Check it

1. Open the live app → About → tap a thumb → Send feedback.
2. A new row should appear in **Community Feedback** within a few seconds.
3. If not: Netlify → Logs → Functions → `report`. "not configured" means a missing environment variable; "airtable write failed 403/404" means the token's base access or the table name.

## Reading feedback during the pilot

- Sort by **Submitted At**; filter **Status = New**.
- Issue reports name the resource (`Resource Name`, `Resource ID`), so a wrong phone number can be fixed in the Resources table and the report marked **Fixed**.
- `Contact (optional)` is only filled when the person chose to leave a phone or email for a reply. Don't copy it anywhere else.
