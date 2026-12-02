const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const form = $('#form');
const cfg = await (await fetch('/api/form')).json();

document.title = cfg.title;
$('#org').textContent = cfg.organisation || '';
$('#title').textContent = cfg.title;
$('#intro').textContent = cfg.intro || '';

function control(q) {
  const name = `q_${q.id}`;
  const desc = `err-${q.id}`;
  if (q.type === 'choice') {
    return `<div class="choices control">${q.options.map((o) => `
      <label class="choice"><input type="radio" name="${name}" value="${esc(o)}"><span>${esc(o)}</span></label>`).join('')}
    </div>`;
  }
  if (q.type === 'scale') {
    const max = q.max || 5;
    const points = Array.from({ length: max }, (_, i) => i + 1);
    return `<div class="control"><div class="scale">${points.map((n) => `
      <label><input type="radio" name="${name}" value="${n}" aria-label="${n} of ${max}"><span>${n}</span></label>`).join('')}
    </div><div class="scale-ends"><span>${esc(q.minLabel || '')}</span><span>${esc(q.maxLabel || '')}</span></div></div>`;
  }
  const tag = q.type === 'textarea' ? 'textarea' : 'input';
  return `<${tag} class="control" id="${name}" name="${name}" maxlength="5000" aria-describedby="${desc}"${q.required ? ' required' : ''}>${tag === 'textarea' ? '</textarea>' : ''}`;
}

$('#questions').innerHTML = cfg.questions.map((q) => {
  const grouped = q.type === 'choice' || q.type === 'scale';
  const opt = q.required ? '' : '<span class="opt">optional</span>';
  const help = q.help ? `<p class="help">${esc(q.help)}</p>` : '';
  const err = `<p class="error" id="err-${q.id}"></p>`;
  return grouped
    ? `<li class="question"><fieldset aria-describedby="err-${q.id}"><legend class="label">${esc(q.label)}${opt}</legend>${help}${control(q)}${err}</fieldset></li>`
    : `<li class="question"><div><label class="label" for="q_${q.id}">${esc(q.label)}${opt}</label>${help}${control(q)}${err}</div></li>`;
}).join('');

const required = ['name', 'roll_no',...cfg.questions.filter((q) => q.required).map((q) => `q_${q.id}`)];
function updateProgress() {
  const data = new FormData(form);
  const filled = required.filter((n) => String(data.get(n) ?? '').trim()).length;
  $('#progress-bar').style.width = `${(filled / required.length) * 100}%`;
}
form.addEventListener('input', updateProgress);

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
  first?.closest('.field, .question')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = new FormData(form);
  const body = {
    name: data.get('name'),
    roll_no: data.get('roll_no'),
    answers: Object.fromEntries(cfg.questions.map((q) => [q.id, data.get(`q_${q.id}`) ?? ''])),
  };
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
