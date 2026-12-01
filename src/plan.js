/* "Optimizar mi PC": one guided flow. The user builds a plan step by step from real readings
   (space, startup apps, Windows settings), confirms it once, and sees what actually changed.
   Shares renderer.js globals: $, call, node, show, analyze, snapshot, setOperating, loadHistory, toast, nova, labels. */
(function () {
  const GiB = 1073741824;
  const size = bytes => bytes >= GiB ? `${(bytes / GiB).toLocaleString('es-ES', { maximumFractionDigits: 1 })} GB` : `${Math.max(0, Math.round(bytes / 1048576)).toLocaleString('es-ES')} MB`;
  const friendly = name => name.replace(/\.lnk$/i, '').replace(/(AutoLaunch)?_[0-9A-F]{16,}$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  // Windows settings offered in the plan: [key, target, title, why, checked by default]
  const SETTINGS = [
    ['windowsTips', false, 'Quitar consejos y sugerencias de Windows', 'Menos avisos que interrumpen. No cambia la velocidad.', true],
    ['gameMode', true, 'Activar Modo Juego', 'Windows da prioridad al juego abierto y no instala actualizaciones mientras juegas.', true],
    ['gameCapture', false, 'Quitar la grabación de Game Bar en segundo plano', 'Si nunca guardas clips con Win+Alt+G, deja de tener un grabador preparado.', false],
    ['backgroundApps', false, 'Frenar apps de la Tienda en segundo plano', 'No se ejecutan si no las usas. Sus notificaciones pueden llegar más tarde.', false],
    ['transparency', false, 'Quitar transparencias', 'Menos trabajo para la gráfica. Útil en portátiles y equipos modestos.', false]
  ];
  const STEPS = [
    ['space', 'Espacio', 'Archivos que sobran'],
    ['startup', 'Arranque', 'Qué se abre al encender'],
    ['settings', 'Windows', 'Ajustes que ayudan'],
    ['summary', 'Tu plan', 'Revisa y hazlo']
  ];
  let data = null, plan = null, step = 0, result = null, loading = false;

  labels.plan = ['Optimizar mi PC.', 'Elige paso a paso qué quieres mejorar. Nada se cambia hasta el final.', 'TU PLAN'];
  const section = node('section'); section.id = 'plan'; section.className = 'view'; section.hidden = true;
  document.querySelector('main footer').before(section);

  /* ---------- Reading ---------- */
  async function load() {
    loading = true; result = null; step = 0; render();
    try {
      if (!snapshot) await analyze();
      const [cleanup, apps, memory] = await Promise.all([
        call('cleanupPreview'), call('startupApps'), call('startupMemory').catch(() => ({}))
      ]);
      const memoryOf = app => memory[String(app.exe || '').replace(/\.exe$/i, '').toLowerCase()] || 0;
      data = { cleanup, apps: apps.map(a => ({ ...a, memory: memoryOf(a) })), values: snapshot?.configuration?.values || {} };
      plan = {
        space: new Set(cleanup.categories.filter(c => c.available && c.id !== 'recycle').map(c => c.id)),
        startup: new Set(data.apps.filter(a => a.enabled && a.advice === 'off').map(key)),
        settings: new Set(SETTINGS.filter(([k, target, , , on]) => on && data.values[k] != null && data.values[k] !== target).map(([k]) => k))
      };
      if (window.starDevice?.() === 'laptop' && data.values.transparency === true) plan.settings.add('transparency');
    } catch (e) { data = null; toast(e.message); }
    finally { loading = false; render(); }
  }
  const key = app => `${app.source}:${app.name}`;

  /* ---------- Totals ---------- */
  function totals() {
    if (!data) return { bytes: 0, apps: 0, memory: 0, settings: 0 };
    const cats = data.cleanup.categories.filter(c => plan.space.has(c.id));
    const apps = data.apps.filter(a => plan.startup.has(key(a)));
    return { bytes: cats.reduce((n, c) => n + c.bytes, 0), apps: apps.length, memory: apps.reduce((n, a) => n + a.memory, 0), settings: plan.settings.size };
  }
  function summaryLine(t = totals()) {
    const parts = [];
    if (t.bytes) parts.push(`${size(t.bytes)} libres`);
    if (t.apps) parts.push(`${t.apps} ${t.apps === 1 ? 'app menos' : 'apps menos'} al encender`);
    if (t.settings) parts.push(`${t.settings} ${t.settings === 1 ? 'ajuste' : 'ajustes'}`);
    return parts.length ? parts.join(' · ') : 'Todavía no has elegido nada';
  }

  /* ---------- Rendering ---------- */
  function choice({ checked, title, detail, value, badge, disabled, onChange }) {
    const label = node('label', undefined, `plan-choice${disabled ? ' disabled' : ''}`);
    const input = node('input'); input.type = 'checkbox'; input.checked = checked; input.disabled = Boolean(disabled);
    input.addEventListener('change', () => { onChange(input.checked); renderBar(); });
    const body = node('span', undefined, 'plan-choice-body'); body.append(node('strong', title), node('small', detail));
    label.append(input, body);
    if (badge) label.append(node('span', badge.text, `tag ${badge.tone || ''}`));
    if (value) label.append(node('span', value, 'plan-value'));
    return label;
  }
  const toggleIn = (set, id) => checked => checked ? set.add(id) : set.delete(id);

  function stepSpace(box) {
    box.append(node('h2', '¿Qué limpiamos?'), node('p', 'Medido en tu equipo ahora mismo. Son archivos temporales y cachés que las apps vuelven a crear. Tus documentos, fotos y contraseñas no se tocan.', 'panel-description'));
    const cats = data.cleanup.categories.filter(c => c.files > 0 || c.busy);
    if (!cats.length) box.append(node('p', 'No hay nada que limpiar ahora mismo. Tu equipo ya está limpio.', 'empty'));
    for (const c of cats.sort((a, b) => b.bytes - a.bytes)) box.append(choice({
      checked: plan.space.has(c.id), title: c.label, detail: c.busy ? c.reason : c.detail, value: size(c.bytes), disabled: !c.available,
      badge: c.id === 'recycle' ? { text: 'No se puede recuperar', tone: 'warning' } : null, onChange: toggleIn(plan.space, c.id)
    }));
  }
  function stepStartup(box) {
    box.append(node('h2', '¿Qué se abre al encender?'), node('p', 'Cada app que quites aquí deja de abrirse sola, pero sigue instalada: la abres cuando quieras. Te marco las que conozco y se pueden quitar sin problema.', 'panel-description'));
    const apps = data.apps.filter(a => a.enabled);
    if (!apps.length) { box.append(node('p', 'Ninguna app tuya se abre al encender. El arranque ya está despejado.', 'empty')); return; }
    const order = { off: 0, ask: 1, keep: 2 };
    for (const a of apps.sort((x, y) => order[x.advice] - order[y.advice] || y.memory - x.memory)) box.append(choice({
      checked: plan.startup.has(key(a)), title: friendly(a.name), detail: a.reason,
      value: a.memory ? `${size(a.memory)} de RAM` : '',
      badge: { off: { text: 'Recomendado quitar', tone: 'good' }, keep: { text: 'Mejor dejarla', tone: 'warning' }, ask: null }[a.advice],
      onChange: toggleIn(plan.startup, key(a))
    }));
    const off = data.apps.filter(a => !a.enabled).length;
    if (off) box.append(node('p', `${off} ${off === 1 ? 'app ya estaba desactivada' : 'apps ya estaban desactivadas'}.`, 'micro'));
  }
  function stepSettings(box) {
    box.append(node('h2', '¿Ajustamos Windows?'), node('p', 'Cambios pequeños y reversibles. Se guarda el valor original de cada uno.', 'panel-description'));
    const offered = SETTINGS.filter(([k, target]) => data.values[k] != null && data.values[k] !== target);
    if (!offered.length) { box.append(node('p', 'Windows ya tiene estos ajustes como recomendamos.', 'empty')); return; }
    for (const [k, , title, why] of offered) box.append(choice({ checked: plan.settings.has(k), title, detail: why, onChange: toggleIn(plan.settings, k) }));
  }
  function stepSummary(box) {
    const t = totals();
    box.append(node('h2', t.bytes || t.apps || t.settings ? 'Esto es lo que voy a hacer' : 'Tu plan está vacío'));
    const list = node('ul', undefined, 'plan-summary');
    const li = (text, sub) => { const el = node('li'); el.append(node('strong', text)); if (sub) el.append(node('small', sub)); list.append(el); };
    if (t.bytes) li(`Liberar ${size(t.bytes)}`, data.cleanup.categories.filter(c => plan.space.has(c.id)).map(c => c.label).join(', '));
    if (t.apps) li(`${t.apps} ${t.apps === 1 ? 'app deja' : 'apps dejan'} de abrirse al encender`, `${data.apps.filter(a => plan.startup.has(key(a))).map(a => friendly(a.name)).join(', ')}${t.memory ? ` · ahora ocupan ${size(t.memory)} de RAM` : ''}`);
    for (const [k, , title] of SETTINGS) if (plan.settings.has(k)) li(title);
    if (!list.children.length) box.append(node('p', 'Vuelve atrás y elige al menos una cosa.', 'empty')); else box.append(list);
    box.append(node('p', plan.space.has('recycle') ? 'Los archivos borrados no se recuperan (incluida la papelera). El inicio y los ajustes se pueden deshacer.' : 'Los archivos temporales borrados no se recuperan; las apps los regeneran. El inicio y los ajustes se pueden deshacer.', 'micro'));
  }
  function renderResult(box) {
    const r = result;
    box.append(node('span', 'LISTO', 'eyebrow'), node('h2', 'Tu PC, más ligero.'));
    const grid = node('div', undefined, 'plan-results');
    const stat = (value, label) => { const el = node('div', undefined, 'plan-stat'); el.append(node('strong', value), node('span', label)); grid.append(el); };
    if (r.freed != null) stat(size(r.freed), 'liberados');
    if (r.apps.length) stat(String(r.apps.length), r.apps.length === 1 ? 'app menos al encender' : 'apps menos al encender');
    if (r.memory) stat(size(r.memory), 'de RAM que usaban esas apps');
    if (r.settings) stat(String(r.settings), r.settings === 1 ? 'ajuste de Windows' : 'ajustes de Windows');
    box.append(grid);
    if (r.errors.length) { const ul = node('ul', undefined, 'plan-errors'); for (const e of r.errors) ul.append(node('li', e)); box.append(node('p', 'Algunas cosas no se pudieron hacer:', 'micro'), ul); }
    if (r.apps.length) box.append(node('p', 'Reinicia el equipo cuando puedas: en el próximo arranque esas apps ya no se abrirán.', 'panel-description'));
    const actions = node('div', undefined, 'plan-actions');
    const home = node('button', 'Volver al inicio', 'button primary'); home.addEventListener('click', () => show('overview'));
    actions.append(home);
    if (r.apps.length || r.entry) { const undo = node('button', 'Deshacer todo', 'button secondary'); undo.addEventListener('click', undoAll); actions.append(undo); }
    box.append(actions);
  }
  const bar = node('div', undefined, 'plan-bar glass');
  function renderBar() { bar.querySelector('.plan-total') && (bar.querySelector('.plan-total').textContent = summaryLine()); }
  function render() {
    section.replaceChildren();
    const box = node('div', undefined, 'panel glass plan-box');
    if (loading) { box.append(node('span', undefined, 'spinner'), node('h2', 'Revisando tu equipo…'), node('p', 'Mido el espacio que sobra y qué se abre al encender. Solo leo, no cambio nada.', 'panel-description')); section.append(box); return; }
    if (result) { renderResult(box); section.append(box); return; }
    if (!data) { box.append(node('h2', 'No se pudo revisar el equipo'), node('p', 'Inténtalo de nuevo.', 'panel-description')); const retry = node('button', 'Reintentar', 'button primary'); retry.addEventListener('click', load); box.append(retry); section.append(box); return; }
    const stepper = node('ol', undefined, 'plan-steps');
    STEPS.forEach(([, title, sub], i) => { const li = node('li', undefined, i === step ? 'current' : i < step ? 'done' : ''); li.append(node('span', String(i + 1)), node('strong', title), node('small', sub)); li.addEventListener('click', () => { step = i; render(); }); stepper.append(li); });
    section.append(stepper);
    [stepSpace, stepStartup, stepSettings, stepSummary][step](box);
    section.append(box);
    bar.replaceChildren(node('span', 'TU PLAN', 'eyebrow'), node('strong', summaryLine(), 'plan-total'));
    const nav = node('div', undefined, 'plan-actions');
    if (step > 0) { const back = node('button', 'Atrás', 'button secondary'); back.addEventListener('click', () => { step--; render(); }); nav.append(back); }
    const last = step === STEPS.length - 1;
    const t = totals();
    const next = node('button', last ? 'Hacerlo' : 'Siguiente', 'button primary');
    next.disabled = last && !(t.bytes || t.apps || t.settings || plan.space.size);
    next.addEventListener('click', () => last ? run() : (step++, render()));
    nav.append(next); bar.append(nav); section.append(bar);
  }

  /* ---------- Doing it ---------- */
  async function run() {
    if (operating) return;
    setOperating(true, 'Optimizando tu PC');
    const r = { freed: null, apps: [], memory: 0, settings: 0, entry: null, errors: [] };
    try {
      if (plan.space.size) {
        try { const fresh = await call('cleanupPreview'); const ids = fresh.categories.filter(c => c.available && plan.space.has(c.id)).map(c => c.id); if (ids.length) { const done = await call('cleanupRun', fresh.token, ids); r.freed = done.freed; for (const d of done.done) if (d.skippedReason) r.errors.push(`${d.label}: ${d.skippedReason}`); } }
        catch (e) { r.errors.push(`Limpieza: ${e.message}`); }
      }
      for (const a of data.apps.filter(a => plan.startup.has(key(a)))) {
        try { await call('setStartup', a.name, false, a.source); r.apps.push(a); r.memory += a.memory; }
        catch (e) { r.errors.push(`${friendly(a.name)}: ${e.message}`); }
      }
      const selection = Object.fromEntries(SETTINGS.filter(([k]) => plan.settings.has(k)).map(([k, target]) => [k, target]));
      if (Object.keys(selection).length) {
        try { const prepared = await call('preview', selection); if (prepared.changes.length) { const done = await call('apply', prepared.token); r.settings = done.changed; r.entry = done.id; } }
        catch (e) { r.errors.push(`Ajustes de Windows: ${e.message}`); }
      }
    } finally {
      result = r; setOperating(false); nova.react(r.errors.length ? 'error' : 'success');
      render(); analyze(); loadHistory();
    }
  }
  async function undoAll() {
    if (operating || !result) return;
    setOperating(true, 'Deshaciendo los cambios');
    const errors = [];
    try {
      for (const a of result.apps) { try { await call('setStartup', a.name, true, a.source); } catch (e) { errors.push(`${friendly(a.name)}: ${e.message}`); } }
      if (result.entry) { try { await call('undo', result.entry); } catch (e) { errors.push(e.message); } }
    } finally {
      setOperating(false); nova.react(errors.length ? 'error' : 'restore');
      toast(errors.length ? `No se pudo deshacer todo: ${errors.join(' ')}` : 'Inicio y ajustes restaurados. Los archivos borrados no se pueden recuperar.');
      result = null; data = null; show('overview'); analyze(); loadHistory();
    }
  }

  window.starOpenPlan = () => { if (operating) return; show('plan'); if (!result) load(); };
  $('optimize').addEventListener('click', window.starOpenPlan);
  document.querySelector('.nav[data-view="plan"]').addEventListener('click', () => { if (!data && !loading && !result) load(); });
})();
