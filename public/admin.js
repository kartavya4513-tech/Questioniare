const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (t) => (t ? new Date(t).toLocaleString() : '');

const state = { page: 1, q: '', items: [], pages: 1 };
const busy = new Map(); // id -> 'generating' | error message

function say(text, isError = false) {
  $('#msg').textContent = text;
  $('#msg').classList.toggle('err', isError);
}

async function load() {
  const res = await fetch(location.origin + `/admin/api/respondents?page=${state.page}&q=${encodeURIComponent(state.q)}`);
  const d = await res.json();
  Object.assign(state, { page: d.page, pages: d.pages, items: d.items });
  $('#count').textContent = `${d.total} ${d.total === 1 ? 'response' : 'responses'}${state.q ? ' match your search' : ''}`;
  $('#pageinfo').textContent = `Page ${d.page} of ${d.pages}`;
  $('#prev').disabled = d.page <= 1;
  $('#next').disabled = d.page >= d.pages;
  render();
}

function stateCell(p) {
  const b = busy.get(p.id);
  if (b === 'generating') return 'Generating…';
  if (b) return `<span class="fail">${esc(b)}</span>`;
  if (!p.report_at) return '<span aria-label="Not generated">—</span>';
  return `<span class="ready">Ready</span>${p.report_model ? `<small class="model">${esc(p.report_model)}</small>` : ''}`;
}

function render() {
  $('#rows').innerHTML = state.items.length
    ? state.items.map((p) => `
      <tr data-id="${p.id}">
        <td><button class="link" data-act="view">${esc(p.name)}</button></td>
        <td class="num">${esc(p.roll_no)}</td>
        <td class="num hide-sm">${esc(fmt(p.submitted_at))}</td>
        <td class="state">${stateCell(p)}</td>
        <td class="act">
          ${p.report_at ? '<button class="small secondary" data-act="view">View</button>' : ''}
          <button class="small" data-act="generate" ${busy.get(p.id) === 'generating' ? 'disabled' : ''}>${p.report_at ? 'Regenerate' : 'Generate report'}</button>
          <button class="small danger" data-act="delete" aria-label="Delete response from ${esc(p.name)}">Delete</button>
        </td>
      </tr>`).join('')
    : `<tr><td colspan="5" class="empty">${state.q ? 'No one matches that search.' : 'No responses yet.'}</td></tr>`;
}

async function generate(id) {
  busy.set(id, 'generating');
  render();
  try {
    const res = await fetch(location.origin + `/admin/api/respondents/${id}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    // A timeout at Vercel returns a plain-text page, not JSON.
    const out = await res.json().catch(() => ({
      error: res.status === 504 ? 'The AI took too long (Gemini is probably busy). Try again in a few minutes.' : `Report generation failed (error ${res.status}).`,
    }));
    if (!res.ok) throw new Error(out.error || 'Report generation failed.');
    const item = state.items.find((p) => p.id === id);
    if (item) Object.assign(item, { report_at: out.report_at, report_model: out.report_model });
    busy.delete(id);
    return true;
  } catch (e) {
    busy.set(id, e.message === 'Failed to fetch' ? 'Could not reach the server.' : e.message);
    return false;
  } finally {
    render();
  }
}

// Run a few at a time so ten reports don't all hit the AI at once.
async function pool(ids, size, fn) {
  let next = 0;
  const worker = async () => { while (next < ids.length) await fn(ids[next++]); };
  await Promise.all(Array.from({ length: Math.min(size, ids.length) }, worker));
}

function downloadZip(ids) {
  location.href = location.origin + `/admin/api/reports.zip?ids=${ids.join(',')}`;
}

$('#gen-page').addEventListener('click', async () => {
  const todo = state.items.filter((p) => !p.report_at).map((p) => p.id);
  const btn = $('#gen-page');
  btn.disabled = true;
  let done = 0;
  let failed = 0;
  if (todo.length) say(`Generating ${todo.length} report${todo.length > 1 ? 's' : ''}… this can take a few minutes.`);
  await pool(todo, 3, async (id) => {
    (await generate(id)) ? done++ : failed++;
    say(`Generated ${done} of ${todo.length}${failed ? ` · ${failed} failed` : ''}…`);
  });
  btn.disabled = false;
  const ready = state.items.filter((p) => p.report_at).map((p) => p.id);
  if (!ready.length) return say('No reports could be generated. See the error next to each student.', true);
  say(failed
    ? `${failed} report${failed > 1 ? 's' : ''} failed (see the table). Downloading the ${ready.length} that are ready.`
    : `All reports on this page are ready. Downloading the zip file.`, failed > 0);
  downloadZip(ready);
});

$('#zip-page').addEventListener('click', () => {
  const ready = state.items.filter((p) => p.report_at).map((p) => p.id);
  if (!ready.length) return say('No reports on this page yet. Generate them first.', true);
  downloadZip(ready);
});

$('#rows').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = Number(btn.closest('tr').dataset.id);
  if (btn.dataset.act === 'generate') {
    say('');
    if (await generate(id)) say('Report generated.');
    return;
  }
  if (btn.dataset.act === 'delete') {
    const p = state.items.find((x) => x.id === id);
    if (!confirm(`Delete the response from ${p.name} (roll no. ${p.roll_no})?\n\nTheir answers and report will be permanently removed. This can't be undone.`)) return;
    btn.disabled = true;
    const res = await fetch(location.origin + `/admin/api/respondents/${id}`, { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) {
      btn.disabled = false;
      return say('Could not delete that response. Try again.', true);
    }
    busy.delete(id);
    say(`Deleted the response from ${p.name}.`);
    return load();
  }
  const r = await (await fetch(location.origin + `/admin/api/respondents/${id}`)).json();
  $('#dlg-title').textContent = r.name;
  $('#dlg-meta').textContent = `Roll no. ${r.roll_no} · submitted ${fmt(r.submitted_at)}`;
  $('#dlg-copy').hidden = !r.report;
  $('#dlg-copy').onclick = async () => {
    await navigator.clipboard.writeText(r.report);
    $('#dlg-copy').textContent = 'Copied';
    setTimeout(() => ($('#dlg-copy').textContent = 'Copy report'), 1500);
  };
  $('#dlg-body').innerHTML = `
    ${r.report ? `<h3>AI report · ${esc(r.report_model || 'unknown model')} · ${esc(fmt(r.report_at))}</h3><div class="report">${esc(r.report)}</div>` : ''}
    <h3>Answers</h3>
    <dl class="qa">${r.answers.map((a) => `<dt>${esc(a.question)}</dt><dd>${esc(a.answer)}</dd>`).join('')}</dl>`;
  $('#dlg').showModal();
});

$('#delete-all').addEventListener('click', async () => {
  const typed = prompt(
    'This permanently deletes EVERY response, with all answers and AI reports. It cannot be undone.\n\n' +
      'Download the Excel file first if you want a copy.\n\nType DELETE to confirm:',
  );
  if (typed === null) return;
  if (typed.trim() !== 'DELETE') return say('Nothing was deleted: you need to type DELETE exactly.', true);
  const res = await fetch(location.origin + '/admin/api/respondents', { method: 'DELETE' }).catch(() => null);
  if (!res?.ok) return say('Could not delete the responses. Try again.', true);
  const { deleted } = await res.json();
  busy.clear();
  state.page = 1;
  say(`Deleted ${deleted} ${deleted === 1 ? 'response' : 'responses'}.`);
  load();
});

$('#dlg-close').addEventListener('click', () => $('#dlg').close());
$('#prev').addEventListener('click', () => { state.page--; load(); });
$('#next').addEventListener('click', () => { state.page++; load(); });
let t;
$('#filter').addEventListener('input', (e) => {
  clearTimeout(t);
  t = setTimeout(() => { state.q = e.target.value.trim(); state.page = 1; load(); }, 250);
});

load();
