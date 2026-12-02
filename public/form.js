const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const form = $('#form');
const cfg = await (await fetch('/api/form')).json();
const questions = cfg.sections.flatMap((s) => s.questions);

document.title = cfg.title;
$('#org').textContent = cfg.organisation || '';
$('#title').textContent = cfg.title;
$('#intro').textContent = cfg.intro || '';
$('#declaration-text').textContent = cfg.declaration;

function options(q) {
  const name = `q_${q.id}`;
  const type = q.type === 'checkbox' ? 'checkbox' : 'radio';
  const all = q.other ? [...q.options, 'Other'] : q.options;
  const other = q.other
    ? `<input class="other-text" name="${name}_other" maxlength="500" aria-label="Other: please specify" placeholder="Please specify" hidden>`
    : '';
  return `<div class="choices control">${all.map((o) => `
    <label class="choice"><input type="${type}" name="${name}" value="${esc(o)}"><span>${esc(o)}</span></label>`).join('')}
  </div>${other}`;
}

function input(q) {
  const name = `q_${q.id}`;
  const common = `class="control" id="${name}" name="${name}" aria-describedby="err-${q.id}"${q.required ? ' required' : ''}`;
  if (q.type === 'textarea') return `<textarea ${common} maxlength="5000"></textarea>`;
  if (q.type === 'number') return `<input ${common} type="number" inputmode="numeric" min="${q.min}" max="${q.max}">`;
  return `<input ${common} maxlength="${q.maxLength || 5000}">`;
}

function question(q) {
  const grouped = q.type === 'choice' || q.type === 'checkbox';
  const opt = q.required ? '' : '<span class="opt">optional</span>';
  const hint = q.type === 'checkbox' ? (q.max ? `Tick up to ${q.max}.` : 'Tick all that apply.') : '';
  const help = q.help || hint ? `<p class="help">${esc(q.help || hint)}</p>` : '';
  const err = `<p class="error" id="err-${q.id}"></p>`;
  const cls = `question${q.showIf ? ' follow' : ''}`;
  const attrs = `class="${cls}" data-id="${q.id}"${q.showIf ? ' hidden' : ''}`;
  return grouped
    ? `<li ${attrs}><fieldset aria-describedby="err-${q.id}"><legend class="label">${esc(q.label)}${opt}</legend>${help}${options(q)}${err}</fieldset></li>`
    : `<li ${attrs}><div><label class="label" for="q_${q.id}">${esc(q.label)}${opt}</label>${help}${input(q)}${err}</div></li>`;
}

const identity = `
  <li class="question"><div><label class="label" for="name">Full name</label>
    <input class="control" id="name" name="name" autocomplete="name" required maxlength="200" aria-describedby="err-name">
    <p class="error" id="err-name"></p></div></li>
  <li class="question"><div><label class="label" for="roll_no">Roll number</label>
    <input class="control" id="roll_no" name="roll_no" autocomplete="off" required maxlength="50" aria-describedby="err-roll_no">
    <p class="error" id="err-roll_no"></p></div></li>`;

$('#sections').innerHTML = cfg.sections.map((s) => `
  <section class="block">
    <h2 class="block-title">${esc(s.title)}</h2>
    ${s.intro ? `<p class="block-intro">${esc(s.intro)}</p>` : ''}
    <ol class="questions${s.identity ? ' plain' : ''}">${s.identity ? identity : ''}${s.questions.map(question).join('')}</ol>
  </section>`).join('');

const visible = (q) => !$(`li[data-id="${q.id}"]`).hidden;
const value = (data, q) => (q.type === 'checkbox' ? data.getAll(`q_${q.id}`) : String(data.get(`q_${q.id}`) ?? '').trim());

// Show follow-ups, "Other" boxes and tick limits to match the current answers.
function sync() {
  const data = new FormData(form);
  for (const q of questions) {
    const li = $(`li[data-id="${q.id}"]`);
    if (q.showIf) li.hidden = String(data.get(`q_${q.showIf.question}`) ?? '') !== q.showIf.equals;
    if (q.other) {
      const box = form.elements[`q_${q.id}_other`];
      const picked = [].concat(value(data, q)).includes('Other');
      if (box.hidden === picked) box.hidden = !picked;
    }
    if (q.type === 'checkbox' && q.max) {
      const full = data.getAll(`q_${q.id}`).length >= q.max;
      li.querySelectorAll('input[type=checkbox]').forEach((b) => (b.disabled = full && !b.checked));
    }
    if (q.notEqual) {
      const first = String(data.get(`q_${q.notEqual}`) ?? '');
      li.querySelectorAll('input[type=radio]').forEach((r) => {
        r.disabled = r.value === first;
        if (r.disabled) r.checked = false;
      });
    }
  }
  const required = [...['name', 'roll_no'].map((n) => String(data.get(n) ?? '').trim()),
    ...questions.filter((q) => q.required && visible(q)).map((q) => value(data, q)), data.get('declaration') ?? ''];
  const filled = required.filter((v) => v.length).length;
  $('#progress-bar').style.width = `${(filled / required.length) * 100}%`;
}
form.addEventListener('input', sync);
form.addEventListener('change', sync);

function showErrors(errors) {
  form.querySelectorAll('.error').forEach((p) => (p.textContent = ''));
  form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  let first = null;
  for (const [key, msg] of Object.entries(errors)) {
    const p = $(`#err-${CSS.escape(key)}`);
    if (p) p.textContent = msg;
    const field = form.elements[key] || form.elements[`q_${key}`];
    const el = field instanceof RadioNodeList ? field[0] : field;
    if (el && !(field instanceof RadioNodeList)) el.setAttribute('aria-invalid', 'true');
    first ??= el;
  }
  first?.focus();
  first?.closest('.question, .block')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = new FormData(form);
  const answers = {};
  for (const q of questions.filter(visible)) {
    answers[q.id] = value(data, q);
    if (q.other) answers[`${q.id}_other`] = String(data.get(`q_${q.id}_other`) ?? '');
  }
  const body = { name: data.get('name'), roll_no: data.get('roll_no'), declaration: $('#declaration').checked, answers };
  const btn = $('#submit');
  btn.disabled = true;
  btn.textContent = 'Submitting…';
  $('#form-error').textContent = '';
  try {
    const res = await fetch('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const out = await res.json();
    if (res.ok) {
      form.hidden = true;
      $('#done').hidden = false;
      $('#done').focus();
      $('#progress-bar').style.width = '100%';
      window.scrollTo({ top: 0 });
      return;
    }
    if (out.errors) {
      showErrors(out.errors);
      $('#form-error').textContent = 'Some answers need attention — see the highlighted questions.';
    } else {
      $('#form-error').textContent = out.error || 'Something went wrong. Please try again.';
    }
  } catch {
    $('#form-error').textContent = 'Could not reach the server. Check your connection and try again — your answers are still here.';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Submit responses';
  }
});
