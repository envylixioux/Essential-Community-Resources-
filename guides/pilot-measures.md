# Pilot measures: five counts, no names

| Count | Where it comes from |
| --- | --- |
| Scans per location per week | PostHog: `qr_scanned`, by `site`, by week |
| Clicks out to a service | PostHog: `resource_call_clicked` + `external_link_clicked` + `directions_clicked` |
| Click rate | clicks out ÷ scans, by `site` |
| Listings confirmed in the last 30 days | Supabase: the `listing_freshness` view |
| Categories opened most | PostHog: `category_selected`, by `category` |

App ratings are in Supabase, not PostHog: open `rating_summary`.

Searches with no result are counted (`search_no_results`), but **the words people type are never collected**, so there is no "top searches" report. The app's privacy statement promises this.

## One QR code per location

`npm run qr:site -- east_la_library` writes `docs/qr/east_la_library.svg` and `.png`. Use lowercase letters, numbers and underscores. The Homeboy code is `docs/qr/homeboy-pilot.*` and reports as `homeboy_industries`. Name the place, never a person or a small group.

## Turning counts on (PostHog)

1. Make a PostHog project. Before anything else, open **Settings → Project → General → IP data capture configuration** and choose to **discard** client IP data. The privacy statement says this is done.
2. Turn off autocapture, session replay, surveys and heatmaps. The app does not load PostHog's script, so nothing uses them.
3. Copy the project token (starts `phc_`). Paste it in `CLA_CONFIG.analytics` in `docs/index.html`: a test project under `development`, the real one under `production`. This token is made to be public; it can only send counts.
4. Open the development site, tap around, and check that events arrive with no address, no city and no person profile.

Visits to Safety and Help Me Now, and taps on safety listings, are sent with no location and a one-time id, so they cannot be joined to a visit. In small numbers even anonymous counts can point to someone: when sharing a report with a partner, leave out any count under 10.
