# Live directory: Supabase setup

The app can read its listings from a Supabase database, so a phone number can be fixed without publishing the site again. Until this is set up, and any time the database is asleep or down, the app uses the last good copy on the phone or the list built into `docs/index.html`.

How it flows: phone → `/.netlify/functions/directory` (our own site) → Supabase. Supabase never sees a visitor. No ZIP code, search or id is sent.

## 1. Create the database (10 minutes)

1. In Supabase, make a new project named `connect-la`, region West US. Save the database password in a password manager.
2. **SQL Editor** → paste all of `supabase/pilot/01_schema.sql` → **Run**.
3. Do the same with `supabase/pilot/02_seed.sql`. It loads the listings that are in the app today.
4. Do the same with `supabase/pilot/03_feedback.sql`, which adds ratings and problem reports (see `feedback-setup.md`).
5. **Table Editor → resources** should show 125 rows.

Done on December 30, 2026: project `connect-la`, region West US. The Airtable listings are in it too.

Do not run `supabase/schema.sql` or `supabase/migrations/`. Those belong to the archived React version.

## 2. Connect the site

In Supabase, **Settings → API Keys**, copy the **publishable** key (starts `sb_publishable_`). In Netlify, project **connectlaapp** → **Environment variables**, add:

| Name | Value |
| --- | --- |
| `SUPABASE_URL` | `https://` + your project ref + `.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | the publishable key |

Set them for branch deploys first, test on the `development` branch deploy, then for production.

The publishable key can only read published listings. **Never** put the secret key (`sb_secret_`) in Netlify, the app or GitHub code. The function refuses it if someone does.

Functions deploy only when Netlify builds from this GitHub repository, not from a drag-and-drop upload.

## 3. Bring in Airtable

1. Airtable → **Resources** table → ⋯ → **Download CSV**.
2. `node tools/airtable-to-sql.mjs Resources.csv --out ~/connect-la-private`
3. Read `airtable-review.md`: likely typing errors, listings the app already has, and places outside Southern California.
4. Run `airtable-import.sql` in the SQL Editor.

New listings arrive **hidden**. Add `--publish-clean` to show the ones with nothing to check, with the "Being verified" notice. Both files hold contact names and emails, so they stay out of this public repository. Airtable is never changed.

## Day to day

- **Fix a listing:** Table Editor → `resources` → edit. It shows in the app in about 15 minutes.
- **Hide a listing:** switch `published` off.
- **After a verification call:** set `verification_status` to `verified` and `last_verified_on` to the day of the call. The database refuses "verified" without a date, and the card shows the date.
- **Government listings:** `official` shows the source and "Call ahead to confirm hours".
- **Shelters and residences:** set `address_mode` to `private`. The database then refuses an address, ZIP or map point.
- **More than one category:** `home_categories`, `sections` and the topic columns each hold a list, like `{housing,health}`.
- **Add a section:** Table Editor → `categories` → new row with `kind` = `section`, an `id` like `veterans`, and both labels. Then add that id to the `sections` list of each listing. The tile and page appear once a published listing is in it. Disability, autism & special needs, and foster youth are already there, waiting for listings.
- **Job fairs and events:** fill in `event_starts_at` and `event_ends_at`, for example `2027-01-21 10:00 America/Los_Angeles`. The listing shows the date, joins the "Job fairs & events" page, and disappears when it ends.
- **Where it came from:** `source_label` is what readers see, `source_url` is the link to the post or page.
- **Fix one ZIP:** add a row to `zip_codes` with the same ZIP in both columns.
- **Problem reports:** open `review_list`. See `feedback-setup.md`.
- **Who to call next:** open the `verification_queue` view. Housing, food, health, documents and reentry come first. A listing returns 30 days after its last call.

## Backups

The free plan keeps no backups, and pauses a project after about a week with little use. The Pro plan ($25 a month in December 2026) has daily backups and does not pause.

`.github/workflows/weekly-backup.yml` saves an encrypted copy every Sunday for 90 days. It needs three GitHub repository secrets: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `BACKUP_PASSPHRASE` (a long phrase you make up and store in a password manager; without it the backup cannot be opened). GitHub runs scheduled jobs from `main` only, so it starts after the next approved merge.

To restore: decrypt with the command in that file, run `node tools/backup-directory.mjs --restore backup.json restore.sql`, then run `restore.sql` in the SQL Editor.
