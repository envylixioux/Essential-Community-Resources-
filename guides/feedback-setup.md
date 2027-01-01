# Ratings and problem reports

People can rate the app (1 to 5 stars, "Did you find what you needed?", an optional comment), say whether a listing was helpful, and tap **Report an issue** on any listing.

How it flows: phone → `/.netlify/functions/report` (our own site) → Supabase. No name, contact, internet address, device or location is saved, and the time is rounded to the hour. If the phone is offline or the database is busy, the message stays on the phone and is tried again the next time the app opens, for up to 30 days.

## Read them

In Supabase, open **Table Editor**:

| Open | To see |
| --- | --- |
| `review_list` | Open problem reports, unsafe and closed first, with the phone and address we show now |
| `app_ratings` | Every app rating and comment |
| `rating_summary` | Ratings by week: how many, the average, how many found what they needed |
| `listing_ratings` | Was this listing helpful? |

Check `review_list` once a week, and every day during the first week of the pilot.

## When a listing is reported wrong

1. Open `review_list` and call the organization.
2. If something changed, fix it in `resources`. If it closed, switch `published` off. Only you change a listing. A report never does.
3. Set `verification_status` and `last_verified_on` if you confirmed every field.
4. Open `listing_reports`, find the same `id` as `report_id`, and set `status` to `fixed`, `no_problem` or `spam`. It then leaves `review_list`.

**What visitors see meanwhile.** One report changes nothing. When two reports in different hours say a listing is closed or unsafe, its card goes back to "Being verified" and says "People told us something may be wrong here. Call before you go." It stays in the app. The label clears by itself when you close the reports. This way one person cannot hide a listing or change its label by tapping twice.

## Set it up

1. In Supabase, run `supabase/pilot/03_feedback.sql` once, after `01` and `02`.
2. Netlify needs the same two variables as the directory: `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. There is nothing else to add.
3. Open the app, tap **Feedback**, send a test, and look for it in `app_ratings`. Then delete the test row.

If it does not arrive: Netlify → **Logs → Functions → report**.

## Email alerts

An email goes out for every problem report, every app rating, and any listing rating that is "not helpful" or has a comment. Reports of "unsafe" or "closed" start with URGENT. The message is saved first, so a failed email loses nothing.

1. Create a free account at resend.com **with the address that should get the alerts**. Without your own web domain, Resend only delivers to that address.
2. In Resend, create an API key with "Sending access".
3. In Netlify → Project configuration → Environment, add `RESEND_API_KEY` and `ALERT_EMAIL`. Mark the key as secret. Never put it in the code.
4. Redeploy, send a test report, and check your inbox and spam folder.

The free plan sends up to 100 emails a day. Messages past that are still saved in Supabase. Comments people type are in the email, so treat the inbox like the database. Saving through Airtable instead does not send these alerts.

## Spam

A hidden box catches robots, only our own site can send, and the database takes at most 60 messages an hour and 10 a day about one listing. The limits count everybody together, because counting per person would mean tracking people.

## Using Airtable instead

If the Supabase variables are missing and `AIRTABLE_TOKEN` and `AIRTABLE_BASE_ID` are set, messages go to a **Community Feedback** table in Airtable (columns in `community-feedback-template.csv`; the token needs only `data.records:write`, on that base). The label rule above works only with Supabase.
