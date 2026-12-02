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

Edit `questions.json`, then restart. Question types: `text`, `textarea`, `choice` (needs `options`), `scale` (`max`, `minLabel`, `maxLabel`).
`reportPrompt` is the instruction sent to the AI along with a person's answers. Students never see it.

## Data

Everything is saved in `data.db` (SQLite):

- `respondents`: id, name, roll_no, submitted_at, report, report_at, report_model
- `answers`: respondent_id, question_id, question (the text at the time), answer

## AI reports

The admin page lists 10 students per page. **Generate report** writes one student's report with Google Gemini (`gemini-4-hydrogen`) and saves it in the database. **Generate reports for this page** writes the missing ones for those 10 students, then downloads a zip file. Each file is named `Name - RollNo.txt`.
**Download all reports (.zip)** gives you every saved report at any time. Each report costs a few cents of API usage.

Back up `data.db`. It is the only copy of the responses.

## Test

```
npm test
```
