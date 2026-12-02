import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.PGLITE_DIR = 'memory://'; // fresh in-memory Postgres per test run
delete process.env.DATABASE_URL;
process.env.ADMIN_PASSWORD = 'secret';
const { server, ai } = await import('./server.js');
ai.report = async (r) => ({ text: `Report for ${r.name}`, model: 'test-model' }); // no real API calls in tests

await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
const auth = { Authorization: 'Basic ' + Buffer.from('admin:secret').toString('base64') };
const json = { ...auth, 'Content-Type': 'application/json' };
test.after(() => server.close());

const good = {
  name: 'Asha Patel',
  roll_no: '21CS042',
  answers: {
    year: 'Second year', favourite_subject: 'Physics', confidence: '4', study_hours: '5–10',
    challenge: 'Time management', motivation: 'My family', learning_style: 'Hands-on practice',
  },
};
const post = (body) => fetch(`${base}/api/submit`, { method: 'POST', body: JSON.stringify(body) });
const list = async (q = '') => (await fetch(`${base}/admin/api/respondents?${q}`, { headers: auth })).json();

test('rejects missing and invalid answers', async () => {
  const res = await post({ ...good, roll_no: ' ', answers: { ...good.answers, year: 'Tenth year', confidence: '9', motivation: '' } });
  assert.equal(res.status, 422);
  const { errors } = await res.json();
  assert.deepEqual(Object.keys(errors).sort(), ['confidence', 'motivation', 'roll_no', 'year']);
});

test('saves responses and pages them 10 at a time', async () => {
  for (let i = 1; i <= 12; i++) assert.equal((await post({ ...good, name: `Student ${i}`, roll_no: `R${i}` })).status, 201);
  assert.equal((await fetch(`${base}/admin/api/respondents`)).status, 401);

  const p1 = await list();
  assert.equal(p1.total, 12);
  assert.equal(p1.pages, 2);
  assert.equal(p1.items.length, 10);
  assert.equal(p1.items[0].roll_no, 'R12');
  assert.equal((await list('page=2')).items.length, 2);
  assert.equal((await list('q=R1')).total, 4); // R1, R10, R11, R12
});

test('generates a report and downloads it in a zip named "name - roll no"', async () => {
  const { items } = await list();
  const id = items[0].id;

  assert.equal((await fetch(`${base}/admin/api/respondents/${id}/report`, { method: 'POST', headers: auth, body: 'x=1' })).status, 415);
  const res = await fetch(`${base}/admin/api/respondents/${id}/report`, { method: 'POST', headers: json, body: '{}' });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.report, 'Report for Student 12');
  assert.equal(out.report_model, 'test-model');
  assert.equal((await list()).items[0].report_model, 'test-model');

  const zip = Buffer.from(await (await fetch(`${base}/admin/api/reports.zip?ids=${id}`, { headers: auth })).arrayBuffer());
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.ok(zip.includes('Student 12 - R12.txt'));

  const all = await fetch(`${base}/admin/api/reports.zip`, { headers: auth });
  assert.equal(all.headers.get('content-type'), 'application/zip');
});

test('deletes a response and its answers, admin only', async () => {
  const before = await list();
  const id = before.items[0].id;
  const del = (headers) => fetch(`${base}/admin/api/respondents/${id}`, { method: 'DELETE', headers });

  assert.equal((await del()).status, 401);
  assert.equal((await del(auth)).status, 200);
  assert.equal((await fetch(`${base}/admin/api/respondents/${id}`, { headers: auth })).status, 404);
  assert.equal((await list()).total, before.total - 1);
  assert.equal((await del(auth)).status, 404);
});

test('public form config does not leak the report prompt', async () => {
  const cfg = await (await fetch(`${base}/api/form`)).json();
  assert.equal(cfg.reportPrompt, undefined);
  assert.ok(cfg.questions.length > 0);
});

test('downloads all responses as an Excel file', async () => {
  const res = await fetch(`${base}/admin/api/responses.xlsx`, { headers: auth });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  assert.ok(buf.includes('xl/worksheets/sheet1.xml'));
  assert.equal((await fetch(`${base}/admin/api/responses.xlsx`)).status, 401);
});

test('makeXlsx escapes text and names columns past Z', async () => {
  const { makeXlsx } = await import('./server.js');
  const zlib = await import('node:zlib');
  const header = Array.from({ length: 30 }, (_, i) => `Q${i}`);
  const buf = makeXlsx(header, [['=1+1 <b>&"', 'x\u0001y']]);
  // Find the sheet's local file entry and inflate it.
  const at = buf.indexOf('xl/worksheets/sheet1.xml');
  const nameLen = buf.readUInt16LE(at - 4);
  const size = buf.readUInt32LE(at - 12);
  const sheet = zlib.inflateRawSync(buf.subarray(at + nameLen, at + nameLen + size)).toString();
  assert.ok(sheet.includes('r="AD1"')); // 30th column
  assert.ok(sheet.includes('=1+1 &lt;b&gt;&amp;&quot;')); // text, not a formula, safely escaped
  assert.ok(sheet.includes('>xy<')); // control character removed
});

test('deletes all responses, admin only', async () => {
  assert.ok((await list()).total > 0);
  assert.equal((await fetch(`${base}/admin/api/respondents`, { method: 'DELETE' })).status, 401);
  const res = await fetch(`${base}/admin/api/respondents`, { method: 'DELETE', headers: auth });
  assert.equal(res.status, 200);
  assert.ok((await res.json()).deleted > 0);
  assert.equal((await list()).total, 0);
});
