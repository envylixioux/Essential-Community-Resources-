# Languages

Connect LA is written in English and Spanish. Four more languages are drafted and **hidden from the public** until a fluent person has checked them:

| Language | File | Status |
|---|---|---|
| Traditional Chinese 中文（繁體） | `docs/lang/zh-Hant.json` | Draft, not checked |
| Eastern Armenian Հայերեն | `docs/lang/hy.json` | Draft, not checked |
| Korean 한국어 | `docs/lang/ko.json` | Draft, not checked |
| Tagalog | `docs/lang/tl.json` | Draft, not checked |

The drafts were machine-made. A wrong word in the safety, legal or medical text could hurt someone, so none of them goes public on a machine's word.

## Where the drafts can be seen

Only on a test copy (an address like `development--connectlaapp.netlify.app`) or on your own computer. There, each language is marked "draft" and a banner says it has not been checked. On the live app the button stays English and Spanish, even if someone changes the setting on their phone.

## Showing a language to the public

1. A fluent speaker checks the text, in this order: safety and crisis, privacy, ratings and buttons, legal rights, then listings.
2. Put their corrections in the language's file. Change only the text on the right; the English on the left is how the app finds it.
3. In `docs/lang/index.json`, for that language, set `"show": true` and `"checkedOn"` to the date they finished (YYYY-MM-DD), and `"checkedBy"` to a role such as "volunteer, native speaker". This file is public, so leave out names unless the person agrees.
4. Run `npm run test:backend`, look at it on the test copy, then ask the founder before it goes live.

Checking the safety and privacy text alone is not enough to show a language, because every page can be opened in it.

## How it works

- `ui` holds screen labels by key. `{0}` and `{1}` are filled in by the app, so keep them.
- `text` holds everything else (listings, rights, safety notes, privacy) by its exact English. When a listing's English changes, its old translation stops showing and that line appears in English until it is translated again. Nobody sees outdated instructions.
- Anything missing shows in English, never blank.
- `docs/lang/es.json` only fills lines that had no Spanish. The main Spanish text stays in `docs/index.html`.
- Names of organizations stay in English, because that is what the sign and the person on the phone say.
- The search assistant understands English and Spanish only. In other languages it says so and points to 911, the categories and 211.

## Adding another language

Copy one of the files, translate it, add a line to `index.json` with `"show": false`, and follow the steps above. For a language read right to left, such as Farsi or Arabic, set `"dir": "rtl"` and check every screen, because the layout has not been tested that way.
