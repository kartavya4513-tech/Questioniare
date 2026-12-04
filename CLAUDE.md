# Online Questionnaire

Students fill in a questionnaire. Answers are stored in Postgres. It is live on Vercel for students, and localhost is kept for testing. An admin page generates an AI report per student and downloads the reports as zip files.

## Stack

Node 24, ESM, no framework. Dependencies: `@google/genai` (Gemini), `@neondatabase/serverless` (live DB), `@electric-sql/pglite` (local DB).

- `node:http` for the server, `zlib` for zip files.
- Database: `openDb()` in `server.js` returns `{ query(text, params) -> rows }`.
  - With `DATABASE_URL` set (Vercel production and preview) it uses Neon Postgres.
  - Without it (localhost and tests) it uses PGlite, an embedded Postgres stored in `.pgdata/` (`PGLITE_DIR`; tests use `memory://`).
  - Write plain Postgres SQL that runs on both: `$1` parameters, no SQLite syntax.
  - Saving a response is one atomic SQL statement (a CTE with `jsonb_to_recordset`), because the Neon HTTP driver has no interactive transactions.
- Plain HTML, CSS and JS in `public/`, with no build step. Edits to `public/` show on browser refresh. Edits to `server.js` need a restart.
- Keep it this way: don't add Express, ORMs, React or zip libraries.

## Commands

- `npm start` runs `node --env-file-if-exists=.env server.js`.
- `npm test` runs `node --test`. The tests start the server on a random port with an in-memory PGlite DB and replace `ai.report` with a stub, so they never call the real API.
- Port 3000. Local `.env` has no `DATABASE_URL` on purpose, so localhost never writes to the live database.

## Files

| File | Contents |
|---|---|
| `server.js` | The whole backend: DB setup and schema, validation, routes, Basic-auth admin, AI call, zip writer (`makeZip`). `export default server` is what Vercel runs; locally it calls `listen` |
| `vercel.json` | `includeFiles` bundles `public/**`, `questions.json` and `roll-numbers.json` with the `server.js` function, which reads them at runtime. Without it, the live site fails |
| `.vercelignore` | Keeps `.env`, `data.db` and `.pgdata` out of uploads |
| `questions.json` | Form config: title, intro, `reportPrompt` (AI system prompt, never sent to the browser), `questions[]` |
| `public/index.html`, `form.js` | Student form, rendered from `/api/form`. Don't name browser scripts `app.js`, `index.js` or `server.js`: Vercel may run them as the server |
| `public/admin.html`, `admin.js` | Admin table (10 per page), report buttons, dialog with answers and report |
| `public/style.css` | Shared styles. Admin-only styles are inline in `admin.html` |
| `roll-numbers.json` | Allowed roll numbers, by class and section |
| `server.test.js` | Tests |
| `.env` | Local settings: `ADMIN_PASSWORD`, `GEMINI_API_KEY`, `PORT`, plus a commented note of the live admin password. Private and gitignored: never print or commit its values |
| `data.db` | Old SQLite file from before the move to Postgres (test data only). No longer used |

The form is the school's stream-guidance questionnaire for Classes IX and X (Minerva Sr. Sec. School). `questions.json` has `sections[]`: Section A student info (`identity: true`, so name and roll no are shown there), B interests, C stream preference, D parent input. It also has a `declaration`: the student must tick it, and the server checks `declaration === true`. `server.js` flattens the sections into `questions`.

Question types: `text` (`maxLength`), `textarea`, `number` (`min`, `max`), `choice` (`options`), `checkbox` (`options`, optional `max`). Each question has `id`, `label`, `required` and an optional `help`. Other flags:
- `other: true` adds an "Other" option with a text box. The answer is sent as `<id>_other` and stored as `Other: text`.
- `showIf: {question, equals}` marks a follow-up. When the follow-up is hidden, it is skipped.
- `notEqual: "<id>"` means the answer must differ from that question's answer (e.g. the second stream preference).

Checkbox answers are stored as one string joined with `; `.

## Data (Postgres)

- `respondents(id, name, roll_no, submitted_at, report, report_at, report_model)`. `report_model` is the Gemini model that actually wrote the report, since the fallback chain can switch models. Students give a name and roll number; there is no email.
- `answers(respondent_id, position, question_id, question, answer)`. The question text is copied in, so old answers survive edits to `questions.json`.
- `id` is an `integer` identity. Times are `timestamptz` and reach the browser as ISO strings.
- For schema changes, add `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` after the `CREATE TABLE`s. The live DB holds real student data, so never drop or recreate tables.

## Routes

- **Public:** `GET /api/form`, `POST /api/submit`.
- **Admin:** everything under `/admin` needs Basic auth with `ADMIN_PASSWORD`, any username. If the password is unset, admin is disabled.
  - `GET /admin/api/respondents?page=&q=`: paged list, 10 per page, searches name or roll number.
  - `GET /admin/api/respondents/:id`: one student's answers and report.
  - `POST /admin/api/respondents/:id/report`: generates a report and saves it.
  - `DELETE /admin/api/respondents/:id`: permanently deletes a student. Their answers go too (`ON DELETE CASCADE`). The admin page asks for confirmation first.
  - `GET /admin/api/reports.zip?ids=1,2`: zip of saved reports. With no `ids`, all saved reports.
  - `GET /admin/api/export.json`: all responses.
  - `GET /admin/api/responses.xlsx`: all responses as Excel, one row per student and one column per question.
    - Built by `makeXlsx`, which writes raw XML parts and zips them with `makeZip`. Don't add an Excel library.
    - All cells are inline strings, so a typed `=` never becomes a formula.
  - `DELETE /admin/api/respondents` (no id): deletes **every** response. The page makes the admin type `DELETE` first.
    - Route order matters: the paged list route only matches `GET`.
- Only roll numbers in `roll-numbers.json` (the school's class lists, grouped by section, roll numbers only, no names) can submit. Any other roll number gets 422 with `errors.roll_no`. Names are not checked, because students misspell them. To add a student, add their roll number to that file and redeploy.
- One submission per roll number (roll numbers are unique across the school). `save()` checks this inside its single SQL statement, and `/api/submit` returns 409 with `errors.roll_no`.
- Every `send()` response carries `frame-ancestors 'none'` and `X-Frame-Options: DENY`, which stops clickjacking.
- Admin POSTs must send `Content-Type: application/json`. This blocks cross-site form CSRF, which would otherwise trigger paid AI calls. Keep the check.
- In `admin.js`, fetch with `location.origin + path`. Relative URLs fail if the page URL contains credentials.

## AI reports

- `ai.report()` in `server.js` calls Google Gemini through the Interactions API (`ai.interactions.create({ model, system_instruction, input, store: false })`). It reads `output_text` and checks that `status === 'completed'`.
- `MODELS` is only `gemini-3.5-flash-lite`. The user chose flash-lite for every report, so don't add other models back unless they ask. A 500/503 (overloaded) waits and retries once. A timeout or a 429 (quota) fails straight away.
- Each call has `timeout_ms` with SDK retries off (`maxRetries: 0`), and a whole report has a 240s budget (`REPORT_BUDGET_MS`). Vercel kills requests at 300s, and the SDK's own retries used to stack past that.
- The key is on Google's **free tier**. Paid tier needs billing turned on in Google AI Studio. Don't add retry loops that burn quota.
- The user switched from Claude to Gemini. Keep Gemini and this model unless they ask to change it. Cost is about 1.5–2¢ per report.
- `store: false` keeps students' answers off Google's servers. Keep it.
- `reportText` wraps the answers in `<student_answers>` tags and strips any copies of that tag from student text. `INJECTION_GUARD` (in code, added to `reportPrompt`) tells the model not to follow instructions found inside them. Keep both.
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

## Deployment (Vercel)

- Vercel project `questionnaire` in team `minerva-dfdc`. This folder is linked through `.vercel/`.
- The project is connected to GitHub (`kartavya4513-tech/Questioniare`). Pushing to `main` deploys to production, and other branches get preview deployments. This is how to deploy, so any laptop can deploy by pushing.
- `npx vercel@latest deploy --prod` still works for a manual deploy. The Vercel CLI isn't installed globally, so use `npx`.
- Students use `https://questionnaire-cyan.vercel.app`, and admin is at `/admin` on the same address. Deployment Protection (Vercel Authentication, all except production domains) is on, so old per-deploy addresses need a Vercel login. That stops anyone getting past newer checks by using an old deploy.
- Production environment variables: `DATABASE_URL` and related vars from the Neon integration (`questionnaire-db`, connected to production and preview only), plus `GEMINI_API_KEY` and `ADMIN_PASSWORD` (sensitive).
- The live admin password is different from the local one.
- Never run `vercel env pull` into `.env`. It would point localhost at the live database.
