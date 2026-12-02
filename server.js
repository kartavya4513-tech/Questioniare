import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { GoogleGenAI } from '@google/genai';

const root = import.meta.dirname;
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const PAGE_SIZE = 10;
const form = JSON.parse(await readFile(path.join(root, 'questions.json'), 'utf8'));

const db = new DatabaseSync(process.env.DB_PATH || path.join(root, 'data.db'));
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS respondents (
    id           INTEGER PRIMARY KEY,
    name         TEXT NOT NULL,
    roll_no      TEXT NOT NULL,
    submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
    report       TEXT,
    report_at    TEXT,
    report_model TEXT
  );
  -- question text is copied in so old answers still make sense after questions.json changes
  CREATE TABLE IF NOT EXISTS answers (
    respondent_id INTEGER NOT NULL REFERENCES respondents(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL,
    question_id   TEXT NOT NULL,
    question      TEXT NOT NULL,
    answer        TEXT NOT NULL,
    PRIMARY KEY (respondent_id, question_id)
  );
`);
// Upgrade databases created by the first version (email instead of roll number, no reports).
const cols = db.prepare('PRAGMA table_info(respondents)').all().map((c) => c.name);
if (cols.includes('email')) db.exec('ALTER TABLE respondents RENAME COLUMN email TO roll_no');
if (!cols.includes('report')) db.exec('ALTER TABLE respondents ADD COLUMN report TEXT; ALTER TABLE respondents ADD COLUMN report_at TEXT');
if (!cols.includes('report_model')) db.exec('ALTER TABLE respondents ADD COLUMN report_model TEXT');

const insertRespondent = db.prepare('INSERT INTO respondents (name, roll_no) VALUES (?, ?)');
const insertAnswer = db.prepare('INSERT INTO answers VALUES (?, ?, ?, ?, ?)');
const getRespondent = db.prepare('SELECT * FROM respondents WHERE id = ?');
const getAnswers = db.prepare('SELECT question_id, question, answer FROM answers WHERE respondent_id = ? ORDER BY position');
const saveReport = db.prepare("UPDATE respondents SET report = ?, report_model = ?, report_at = datetime('now') WHERE id = ?");
const search = "(name LIKE :q OR roll_no LIKE :q)";
const countPage = db.prepare(`SELECT count(*) AS n FROM respondents WHERE ${search}`);
const listPage = db.prepare(`SELECT id, name, roll_no, submitted_at, report_at, report_model FROM respondents WHERE ${search} ORDER BY id DESC LIMIT :limit OFFSET :offset`);
const allRespondents = db.prepare('SELECT * FROM respondents ORDER BY id DESC');
const allWithReports = db.prepare('SELECT * FROM respondents WHERE report IS NOT NULL ORDER BY name');

export function validate(body) {
  const errors = {};
  const name = String(body?.name ?? '').trim();
  const roll = String(body?.roll_no ?? '').trim();
  if (!name || name.length > 200) errors.name = 'Please enter your full name.';
  if (!roll || roll.length > 50) errors.roll_no = 'Please enter your roll number.';

  const answers = [];
  form.questions.forEach((q, i) => {
    const a = String(body?.answers?.[q.id] ?? '').trim();
    if (!a) {
      if (q.required) errors[q.id] = 'This question needs an answer.';
    } else if (a.length > 5000) errors[q.id] = 'Please keep this under 5,000 characters.';
    else if (q.type === 'choice' && !q.options.includes(a)) errors[q.id] = 'Please choose one of the options.';
    else if (q.type === 'scale' && !(/^\d+$/.test(a) && a >= 1 && a <= (q.max || 5))) errors[q.id] = 'Please choose a point on the scale.';
    else answers.push([i, q.id, q.label, a]);
  });
  return { errors, name, roll, answers };
}

function save({ name, roll, answers }) {
  db.exec('BEGIN');
  try {
    const id = insertRespondent.run(name, roll).lastInsertRowid;
    for (const a of answers) insertAnswer.run(id, ...a);
    db.exec('COMMIT');
    return id;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// Plain text an AI model can read directly: one person, every question with its answer.
function reportText(r, answers) {
  return [
    `Student: ${r.name}`,
    `Roll number: ${r.roll_no}`,
    `Submitted: ${r.submitted_at} UTC`,
    '',
    ...answers.flatMap((a, i) => [`Q${i + 1}. ${a.question}`, `Answer: ${a.answer}`, '']),
  ].join('\n');
}

let gemini;
// Tried in order. Free-tier keys have small per-model daily quotas, so a 429 moves on to the next model.
const MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const statusOf = (e) => e.status ?? Number(String(e.message).slice(0, 3));
const busyStatus = (e) => [429, 500, 503].includes(statusOf(e));

// Replaceable so tests run without calling the real API.
export const ai = {
  async report(r, answers) {
    if (!process.env.GEMINI_API_KEY) throw Object.assign(new Error('missing key'), { status: 401 });
    gemini ??= new GoogleGenAI({}); // reads GEMINI_API_KEY
    let lastError;
    for (const model of MODELS) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const result = await gemini.interactions.create({
            model,
            system_instruction: form.reportPrompt,
            input: reportText(r, answers),
            store: false, // don't keep students' answers on Google's servers
          });
          const text = (result.output_text || '').trim();
          if (result.status !== 'completed' || !text)
            throw new Error(`The AI did not finish the report (status: ${result.status}). Try again.`);
          return { text, model };
        } catch (e) {
          if (!busyStatus(e)) throw e;
          lastError = e;
          if (statusOf(e) === 429) {
            console.warn(`${model}: quota or rate limit reached, trying the next model`);
            break; // retrying a used-up quota only wastes requests
          }
          console.warn(`${model} busy (attempt ${attempt}), retrying…`);
          await new Promise((ok) => setTimeout(ok, attempt * 3000));
        }
      }
    }
    throw lastError;
  },
};

function aiErrorMessage(e) {
  if ([401, 403].includes(e.status) || /api.?key/i.test(e.message))
    return 'No valid Gemini API key. Set GEMINI_API_KEY in .env and restart the server.';
  if (statusOf(e) === 429)
    return 'Gemini usage limit reached. Turn on billing in Google AI Studio, or wait until the daily limit resets.';
  if (busyStatus(e)) return 'Gemini is overloaded right now. Wait a minute and try again.';
  if (/fetch failed|ENOTFOUND|ECONNRESET/i.test(e.message + (e.cause?.code ?? '')))
    return 'Could not reach the AI service. Check the internet connection.';
  return e.message || 'Report generation failed.';
}

// --- zip (stored files, deflate) ---------------------------------------------
function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return [time, date];
}

export function makeZip(files) {
  const [time, date] = dosDateTime();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // UTF-8 file names
    head.writeUInt16LE(8, 8); // deflate
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    locals.push(head, nameBuf, body);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    head.copy(cen, 8, 6, 30); // flags..name length are identical to the local header
    cen.writeUInt32LE(offset, 42);
    centrals.push(cen, nameBuf);
    offset += head.length + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function reportsZip(rows) {
  const used = new Set();
  const files = rows.map((r) => {
    const clean = (s) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
    let name = `${clean(r.name)} - ${clean(r.roll_no)}`;
    if (used.has(name.toLowerCase())) name += ` (${r.id})`;
    used.add(name.toLowerCase());
    const text = `${r.name}\nRoll number: ${r.roll_no}\nReport generated: ${r.report_at} UTC by ${r.report_model || 'unknown model'}\n\n${r.report}\n`;
    return { name: `${name}.txt`, data: Buffer.from(text, 'utf8') };
  });
  return makeZip(files);
}

// --- http --------------------------------------------------------------------
function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const [scheme, encoded] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Basic' || !encoded) return false;
  const given = Buffer.from(Buffer.from(encoded, 'base64').toString().split(':').slice(1).join(':'));
  const expected = Buffer.from(ADMIN_PASSWORD);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
};

const download = (res, filename, buf) => {
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': buf.length,
  });
  res.end(buf);
};

const files = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/admin': ['admin.html', 'text/html'],
  '/admin/admin.js': ['admin.js', 'text/javascript'],
};

async function readBody(req, limit = 100_000) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > limit) throw Object.assign(new Error('Too large'), { status: 413 });
  }
  return JSON.parse(data);
}

async function handleAdmin(req, res, url) {
  const p = url.pathname;
  // POSTs must be JSON: a plain cross-site form can't send that, so a page elsewhere can't trigger paid AI calls.
  if (req.method === 'POST' && !String(req.headers['content-type']).startsWith('application/json'))
    return send(res, 415, { error: 'JSON required' });

  if (p === '/admin/api/respondents') {
    const q = `%${url.searchParams.get('q') || ''}%`;
    const total = countPage.get({ q }).n;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(pages, Math.max(1, Number(url.searchParams.get('page')) || 1));
    const items = listPage.all({ q, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
    return send(res, 200, { items, page, pages, total });
  }

  if (p === '/admin/api/export.json') {
    const all = allRespondents.all().map((r) => ({ ...r, answers: getAnswers.all(r.id) }));
    res.setHeader('Content-Disposition', 'attachment; filename="responses.json"');
    return send(res, 200, all);
  }

  if (p === '/admin/api/reports.zip') {
    const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean).map(Number);
    const rows = ids.length ? ids.map((id) => getRespondent.get(id)).filter((r) => r?.report) : allWithReports.all();
    if (!rows.length) return send(res, 404, 'No generated reports to download yet.', 'text/plain; charset=utf-8');
    const stamp = new Date().toISOString().slice(0, 10);
    return download(res, `reports-${stamp}.zip`, reportsZip(rows));
  }

  const m = p.match(/^\/admin\/api\/respondents\/(\d+)(\/report)?$/);
  if (m) {
    const r = getRespondent.get(Number(m[1]));
    if (!r) return send(res, 404, { error: 'Not found' });
    const answers = getAnswers.all(r.id);
    if (m[2] && req.method === 'POST') {
      try {
        const { text, model } = await ai.report(r, answers);
        saveReport.run(text, model, r.id);
      } catch (e) {
        console.error(`Report for respondent ${r.id} failed:`, e);
        return send(res, 502, { error: aiErrorMessage(e) });
      }
      const { report, report_at, report_model } = getRespondent.get(r.id);
      return send(res, 200, { report, report_at, report_model });
    }
    if (!m[2]) return send(res, 200, { ...r, answers });
  }
  send(res, 404, { error: 'Not found' });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/admin' || p.startsWith('/admin/')) {
    if (!ADMIN_PASSWORD) return send(res, 503, 'Admin is disabled. Start the server with ADMIN_PASSWORD set.', 'text/plain');
    if (!isAdmin(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Questionnaire admin"' });
      return res.end('Login required');
    }
    if (!files[p]) return handleAdmin(req, res, url);
  }

  if (req.method === 'GET' && files[p]) {
    const [file, type] = files[p];
    return send(res, 200, await readFile(path.join(root, 'public', file)), `${type}; charset=utf-8`);
  }

  if (req.method === 'GET' && p === '/api/form') {
    const { reportPrompt, ...publicForm } = form;
    return send(res, 200, publicForm);
  }

  if (req.method === 'POST' && p === '/api/submit') {
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return send(res, e.status || 400, { error: 'Invalid request.' });
    }
    const result = validate(body);
    if (Object.keys(result.errors).length) return send(res, 422, { errors: result.errors });
    save(result);
    return send(res, 201, { ok: true });
  }

  send(res, 404, 'Not found', 'text/plain');
}

export const server = http.createServer((req, res) =>
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Something went wrong. Please try again.' });
  }),
);

if (process.argv[1] === import.meta.filename) {
  server.listen(PORT, () => {
    console.log(`Questionnaire: http://localhost:${PORT}`);
    console.log(ADMIN_PASSWORD ? `Admin:         http://localhost:${PORT}/admin` : 'Admin disabled: set ADMIN_PASSWORD to enable /admin');
    if (!process.env.GEMINI_API_KEY) console.log('Note: GEMINI_API_KEY is not set, so AI report generation will fail.');
  });
}
