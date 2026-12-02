# Online Questionnaire

Needs Node.js 22.13 or newer. Run `npm install` once.

## Run

Settings live in `.env` (admin password, Gemini API key, port). Edit it, then:

```
npm start
```

Keep `.env` private and never share or commit it.

- Form: http://localhost:3000
- Admin: http://localhost:3000/admin (any username, the password above)

## Change the questions

Edit `questions.json`, then restart. The questions are grouped in `sections`. Question types: `text`, `textarea`, `number`, `choice`, `checkbox` (with `max` for "tick up to N"). Add `"other": true` for an "Other: ___" option, `showIf` for a follow-up question.
`reportPrompt` is the instruction sent to the AI along with a person's answers. Students never see it.

## Data

- **Online:** Neon Postgres, set up through Vercel.
- **Locally:** an embedded Postgres stored in `.pgdata/`. It is only for testing and is separate from the live data.

Tables:
- `respondents`: id, name, roll_no, submitted_at, report, report_at, report_model
- `answers`: respondent_id, position, question_id, question (the text at the time), answer

## Online version

Deploy with `npx vercel@latest deploy --prod`. Settings for the live site are stored in Vercel, not in `.env`.

## AI reports

The admin page lists 10 students per page. **Generate report** writes one student's report with Google Gemini (`gemini-4-hydrogen`) and saves it in the database. **Generate reports for this page** writes the missing ones for those 10 students, then downloads a zip file. Each file is named `Name - RollNo.txt`.
**Download all reports (.zip)** gives you every saved report at any time. Each report costs a few cents of API usage.


## Test

```
npm test
```
