# Online Questionnaire

Students fill in a questionnaire. Answers are stored in SQLite. An admin page generates an AI report per student and downloads the reports as zip files.

## Stack

Node 24, ESM, no framework. The only dependency is `@google/genai` (Gemini SDK).

- `node:http` for the server, `node:sqlite` (`DatabaseSync`) for the database, `zlib` for zip files.
- Plain HTML, CSS and JS in `public/`, with no build step. Edits to `public/` show on browser refresh. Edits to `server.js` need a restart.
- Keep it this way: don't add Express, ORMs, React or zip libraries.

## Commands

- `npm start` runs `node --env-file-if-exists=.env server.js`.
- `npm test` runs `node --test`. The tests start the server on a random port with a temporary DB and replace `ai.report` with a stub, so they never call the real API.
- Port 3000. The SQLite "experimental" warning on start is normal.

## Files

| File | Contents |
|---|---|
| `server.js` | The whole backend: schema and migrations, validation, routes, Basic-auth admin, AI call, zip writer (`makeZip`) |
| `questions.json` | Form config: title, intro, `reportPrompt` (AI system prompt, never sent to the browser), `questions[]` |
| `public/index.html`, `app.js` | Student form, rendered from `/api/form` |
| `public/admin.html`, `admin.js` | Admin table (10 per page), report buttons, dialog with answers and report |
| `public/style.css` | Shared styles. Admin-only styles are inline in `admin.html` |
| `server.test.js` | Tests |
| `.env` | `ADMIN_PASSWORD`, `GEMINI_API_KEY`, `PORT`. Private and gitignored: never print or commit its values |

Question types: `text`, `textarea`, `choice` (`options`), `scale` (`max`, `minLabel`, `maxLabel`). Each question has `id`, `label`, `required` and an optional `help`.

## Data (`data.db`)

- `respondents(id, name, roll_no, submitted_at, report, report_at, report_model)`. `report_model` is the Gemini model that actually wrote the report, since the fallback chain can switch models. Students give a name and roll number; there is no email.
- `answers(respondent_id, position, question_id, question, answer)`. The question text is copied in, so old answers survive edits to `questions.json`.
- Times are stored as SQLite UTC text (`datetime('now')`).
- Schema changes go in the migration block after `CREATE TABLE` in `server.js`: check `PRAGMA table_info`, then `ALTER TABLE`. The live DB holds real data, so never drop or recreate tables.

## Routes

- **Public:** `GET /api/form`, `POST /api/submit`.
- **Admin:** everything under `/admin` needs Basic auth with `ADMIN_PASSWORD`, any username. If the password is unset, admin is disabled.
  - `GET /admin/api/respondents?page=&q=`: paged list, 10 per page, searches name or roll number.
  - `GET /admin/api/respondents/:id`: one student's answers and report.
  - `POST /admin/api/respondents/:id/report`: generates a report and saves it.
  - `GET /admin/api/reports.zip?ids=1,2`: zip of saved reports. With no `ids`, all saved reports.
  - `GET /admin/api/export.json`: all responses.
- Admin POSTs must send `Content-Type: application/json`. This blocks cross-site form CSRF, which would otherwise trigger paid AI calls. Keep the check.
- In `admin.js`, fetch with `location.origin + path`. Relative URLs fail if the page URL contains credentials.

## AI reports

- `ai.report()` in `server.js` calls Google Gemini through the Interactions API (`ai.interactions.create({ model, system_instruction, input, store: false })`). It reads `output_text` and checks that `status === 'completed'`.
- Models are tried in order from `MODELS`: `gemini-4-hydrogen`, then `gemini-3.8-flash`, then `gemini-3.5-flash-lite`. A 429 (quota) moves straight to the next model. A 500/503 (overloaded) waits and retries once first.
- The key is on Google's **free tier**: Hydrogen allows only 20 requests a day, so most reports currently come from flash-lite. Paid tier needs billing turned on in Google AI Studio. Don't add retry loops that burn quota.
- The user switched from Claude to Gemini. Keep Gemini and this model unless they ask to change it. Cost is about 1.5–2¢ per report.
- `store: false` keeps students' answers off Google's servers. Keep it.
- When editing `.env`, never delete lines with values (such as an API key) that the user added. Comment them out instead.
- The report prompt asks for plain text (no Markdown) because reports are saved as `.txt`.
- "Generate reports for this page" runs only students without a report, 3 at a time from the browser (keeps HTTP requests short), then downloads a zip of that page.
- Zip entries are named `Name - RollNo.txt`, with ` (id)` added if two names collide.

## Design

Plain editorial look, chosen so the site doesn't look AI-generated. Keep it that way:

- Paper background `#f6f4ef`, ink `#1d1d1b`, one accent (deep green `#1f4a38`).
- Newsreader serif for headings, IBM Plex Sans for body text.
- 3px corner radius, 1px rules.
- No gradients, emoji, heavy shadows or purple.
- Keep accessibility: labels, fieldset/legend for radio groups, `aria-invalid`, visible focus outlines.
