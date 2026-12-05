import * as S from './store.js';
import { initToolbar, mountSheet, unmountSheet, refreshSheet, applyPenFields, isDrawing, toast } from './ink.js';

// ---------- fechas ----------
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MES3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const DIA3 = ['LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB', 'DOM'];
const DIA1 = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
const pad = n => String(n).padStart(2, '0');
const K = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const KM = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const P = s => { const [y, m, d] = (s || '').split('-').map(Number); const r = new Date(y, (m || 1) - 1, d || 1); return isNaN(r) ? new Date() : r; };
const addD = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const mon = d => addD(d, -((d.getDay() + 6) % 7));
const wd = d => (d.getDay() + 6) % 7;
const today = () => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate()); };
const same = (a, b) => K(a) === K(b);
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 3 - ((t.getUTCDay() + 6) % 7));
  const y = t.getUTCFullYear(), jan4 = new Date(Date.UTC(y, 0, 4));
  return [y, 1 + Math.round(((t - jan4) / 864e5 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)];
}
const doy = d => Math.round((d - new Date(d.getFullYear(), 0, 1)) / 864e5) + 1;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- documentos ----------
const blank = n => Array.from({ length: n }, () => ({ t: '', d: false }));
const DEF = {
  day: () => ({ allday: '', hours: {}, prios: blank(3), notes: '', ink: [], zones: {} }),
  journal: () => ({ mood: 0, energy: 0, best: '', grat: ['', '', ''], text: '', ink: [], zones: {} }),
  week: () => ({ days: ['', '', '', '', '', '', ''], tasks: blank(4), notes: '', ink: [], zones: {} }),
  month: () => ({ zones: {} }),
  habits: () => ({ names: ['', '', '', '', '', ''], marks: {}, zones: {} }),
  reflect: () => ({ mood: 0, good: '', hard: '', grat: '', next: '', zones: {} }),
  year: () => ({ intent: '', ink: [], zones: {} }),
  note: () => ({ title: '', text: '', ink: [], zones: {}, created: Date.now() }),
};
const load = (key, type) => Object.assign(DEF[type](), S.get(key) || {});
// Los cambios se agrupan 350 ms antes de guardarse; mientras tanto se copian al
// instante en localStorage para no perder nada si la app se cierra de golpe.
const pending = new Map();
function mirror() {
  try {
    if (pending.size) localStorage.setItem('agenda.pending', JSON.stringify(Object.fromEntries([...pending].map(([k, p]) => [k, p.doc]))));
    else localStorage.removeItem('agenda.pending');
  } catch (e) { /* almacenamiento lleno: el guardado normal sigue funcionando */ }
}
function save(key, doc) {
  const p = pending.get(key);
  if (p) clearTimeout(p.t);
  pending.set(key, { doc, t: setTimeout(() => { pending.delete(key); S.put(key, doc).then(ok => ok && mirror()); }, 350) });
  mirror();
}
function flush() {
  const writes = [];
  for (const [key, p] of pending) { clearTimeout(p.t); writes.push(S.put(key, p.doc)); }
  pending.clear();
  // La copia en localStorage solo se borra cuando IndexedDB confirma la escritura.
  if (writes.length) Promise.all(writes).then(ok => { if (!pending.size && ok.every(Boolean)) mirror(); });
}
function recoverPending() {
  try {
    const pd = JSON.parse(localStorage.getItem('agenda.pending') || '{}');
    for (const [k, v] of Object.entries(pd)) S.put(k, v);
  } catch (e) { /* copia dañada: se ignora */ }
  localStorage.removeItem('agenda.pending');
}
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) {
  const ks = p.split('.'), last = ks.pop();
  const t = ks.reduce((a, k) => (a[k] ??= {}), o);
  t[last] = v;
}
const hasInk = d => !!d && ((d.ink || []).length > 0 || Object.values(d.zones || {}).some(a => Array.isArray(a) && a.length));
const hasText = j => j && ((j.text || '').trim() || (j.best || '').trim() || hasInk(j) || j.mood);

// ---------- estado de la interfaz ----------
const app = document.getElementById('app');
let ctx = today();
let deferredRender = false;

function setPen(on, say) {
  document.body.classList.toggle('pen-mode', on);
  localStorage.setItem('agenda.pen2', on ? '1' : '0');
  const b = document.getElementById('modeBtn');
  if (b) b.innerHTML = on ? '✎ Lápiz' : 'Aa Teclado';
  applyPenFields();
  if (say) toast(on ? 'Lápiz: escribe en cualquier parte' : 'Teclado');
}
// Tinta en toda la vista: los trazos se guardan en el documento de la página.
function sheet(key, doc) {
  mountSheet(app, doc, () => save(key, doc));
  applyPenFields();
}

// ---------- piezas comunes ----------
function header(o) {
  const mo = mon(ctx);
  const tabs = [
    ['Año', `#/anio/${ctx.getFullYear()}`], ['Mes', `#/mes/${KM(ctx)}`], ['Semana', `#/semana/${K(mo)}`],
    ['Día', `#/dia/${K(ctx)}`], ['Diario', `#/diario/${K(ctx)}`], ['Notas', '#/notas'],
  ];
  const st = S.status().status;
  return `<header class="hd">
    <div class="hd-top">
      <span class="eyebrow"><i class="dia"></i>${esc(o.label)}</span>
      <span class="hd-nav">
        ${o.prev ? `<a class="pill" href="${o.prev[1]}">‹ ${esc(o.prev[0])}</a>` : ''}
        ${o.next ? `<a class="pill" href="${o.next[1]}">${esc(o.next[0])} ›</a>` : ''}
      </span>
    </div>
    <h1 class="title">${esc(o.title)}${o.sup ? `<sup>${esc(o.sup)}</sup>` : ''}</h1>
    <nav class="tabs">
      ${tabs.map(([t, h]) => `<a href="${h}" class="${t === o.active ? 'on' : ''}">${t}</a>`).join('')}
      <span class="grow"></span>
      <a class="pill" href="#/dia/${K(today())}">Hoy</a>
      <button class="pill mode" id="modeBtn" type="button">${document.body.classList.contains('pen-mode') ? '✎ Lápiz' : 'Aa Teclado'}</button>
      <a class="syncdot s-${st}" href="#/ajustes" title="Sincronización y ajustes" aria-label="Sincronización y ajustes"></a>
    </nav>
    ${o.sub ? `<div class="hd-sub">${o.sub}</div>` : ''}
  </header>`;
}
const pill = (txt, href, strong) => `<a class="pill${strong ? ' strong' : ''}" href="${href}">${txt}</a>`;
const lab = t => `<span class="label">${esc(t)}</span>`;
const inkBox = (bind, cls = '') =>
  `<div class="inkwrap ${cls}" data-zone="ink"><textarea class="lined" data-b="${bind}" spellcheck="true"></textarea></div>`;
const scale = (name, n, l, r) =>
  `<div class="scale" data-scale="${name}"><i>${l}</i><span>${Array.from({ length: n }, (_, i) => `<button type="button" class="circ" data-v="${i + 1}" aria-label="${i + 1} de ${n}"></button>`).join('')}</span><i>${r}</i></div>`;
const checks = (path, n) => Array.from({ length: n }, (_, i) =>
  `<label class="chk"><input type="checkbox" data-b="${path}.${i}.d"><span class="num">${pad(i + 1)}</span><input type="text" data-b="${path}.${i}.t"></label>`).join('');

function bind(root, key, doc) {
  root.querySelectorAll('[data-b]').forEach(el => {
    const p = el.dataset.b, v = getPath(doc, p);
    if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? '';
    const grow = el.tagName === 'TEXTAREA' && !el.closest('.inkwrap');
    const fit = () => { el.style.height = 'auto'; el.style.height = Math.max(el.scrollHeight, (+el.getAttribute('rows') || 3) * 32) + 'px'; };
    if (grow) requestAnimationFrame(fit);
    el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', () => {
      setPath(doc, p, el.type === 'checkbox' ? el.checked : el.value);
      if (grow) fit();
      save(key, doc);
    });
  });
  root.querySelectorAll('[data-scale]').forEach(el => {
    const name = el.dataset.scale;
    const paint = () => el.querySelectorAll('.circ').forEach(b => b.classList.toggle('on', +b.dataset.v === doc[name]));
    paint();
    el.addEventListener('click', e => {
      const b = e.target.closest('.circ'); if (!b) return;
      doc[name] = doc[name] === +b.dataset.v ? 0 : +b.dataset.v;
      paint(); save(key, doc);
    });
  });
}

function swipe(el, onLeft, onRight) {
  let x0 = null, y0 = 0;
  el.addEventListener('touchstart', e => { if (e.touches.length === 1 && e.touches[0].touchType !== 'stylus') { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; } }, { passive: true });
  el.addEventListener('touchend', e => {
    if (x0 == null) return;
    const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0; x0 = null;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) (dx < 0 ? onLeft : onRight)();
  }, { passive: true });
}

// ---------- vistas ----------
function viewMonth(d) {
  const y = d.getFullYear(), m = d.getMonth(), t = today();
  ctx = (t.getFullYear() === y && t.getMonth() === m) ? t : new Date(y, m, 1);
  const first = new Date(y, m, 1), last = new Date(y, m + 1, 0), start = mon(first);
  const rows = Math.ceil((wd(first) + last.getDate()) / 7);
  const pm = new Date(y, m - 1, 1), nm = new Date(y, m + 1, 1);
  let grid = `<div class="mg-h"><span>Sem</span>${DIA3.map(x => `<span>${x}</span>`).join('')}</div><div class="mg" style="--rows:${rows}">`;
  for (let r = 0; r < rows; r++) {
    const wk = addD(start, 7 * r);
    grid += `<a class="wkc" href="#/semana/${K(wk)}"><span class="label">Sem</span><b>${isoWeek(wk)[1]}</b></a>`;
    for (let i = 0; i < 7; i++) {
      const dd = addD(wk, i), dk = K(dd), inm = dd.getMonth() === m;
      const day = S.get('day:' + dk), jr = S.get('journal:' + dk);
      const sn = [];
      if (day) {
        if ((day.allday || '').trim()) sn.push(`<span class="sn all">${esc(day.allday)}</span>`);
        Object.keys(day.hours || {}).map(Number).sort((a, b) => a - b).forEach(h => {
          if ((day.hours[h] || '').trim()) sn.push(`<span class="sn"><em>${h}:00</em> ${esc(day.hours[h])}</span>`);
        });
      }
      const pr = day ? (day.prios || []).filter(p => (p.t || '').trim()) : [];
      const done = pr.filter(p => p.d).length;
      grid += `<a class="dc${inm ? '' : ' out'}${same(dd, t) ? ' today' : ''}${i > 4 ? ' we' : ''}" href="#/dia/${dk}" data-zone="c${dk}">
        <span class="dn">${dd.getDate()}</span>${sn.slice(0, 3).join('')}${sn.length > 3 ? `<span class="sn more">+${sn.length - 3} más</span>` : ''}
        <span class="ind">${pr.length ? `<span class="pr${done === pr.length ? ' full' : ''}">${done}/${pr.length}</span>` : ''}${hasInk(day) ? '<i class="pen" title="Escrito a mano">✎</i>' : ''}${hasText(jr) ? '<i class="dia" title="Diario escrito"></i>' : ''}</span></a>`;
    }
  }
  grid += '</div>';
  app.innerHTML = header({
    label: `Mes ${pad(m + 1)} · ${y}`, title: MESES[m], sup: String(y), active: 'Mes',
    prev: [MES3[pm.getMonth()], `#/mes/${KM(pm)}`], next: [MES3[nm.getMonth()], `#/mes/${KM(nm)}`],
    sub: pill('‹ Año ' + y, `#/anio/${y}`),
  }) + `<section class="month" data-zone="grid">${grid}</section>
  <section class="cards3" data-zone="cards">
    <a class="card strong" href="#/habitos/${KM(first)}">${lab('Páginas de ' + MESES[m])}<b>Habit tracker</b><i>→</i></a>
    <a class="card" href="#/reflexion/${KM(first)}">${lab('Páginas de ' + MESES[m])}<b>Reflexión</b><i>→</i></a>
    <a class="card" href="#/diario/${K(ctx)}">${lab('Escribir')}<b>Diario</b><i>→</i></a>
  </section>`;
  sheet('month:' + KM(first), load('month:' + KM(first), 'month'));
  swipe(app.querySelector('.month'), () => go(`#/mes/${KM(nm)}`), () => go(`#/mes/${KM(pm)}`));
}

function mini(y, m) {
  const first = new Date(y, m, 1), last = new Date(y, m + 1, 0), start = mon(first), t = today();
  const rows = Math.ceil((wd(first) + last.getDate()) / 7);
  let h = `<section class="mini" data-zone="m${m}"><a class="mini-t" href="#/mes/${y}-${pad(m + 1)}">${MESES[m]}</a><div class="mini-g"><span></span>${DIA1.map(x => `<span class="label">${x}</span>`).join('')}`;
  for (let r = 0; r < rows; r++) {
    const wk = addD(start, 7 * r);
    h += `<a class="wn" href="#/semana/${K(wk)}">${isoWeek(wk)[1]}</a>`;
    for (let i = 0; i < 7; i++) {
      const dd = addD(wk, i);
      if (dd.getMonth() !== m) { h += '<span></span>'; continue; }
      const dk = K(dd), has = S.has('day:' + dk) || S.has('journal:' + dk);
      h += `<a class="md${same(dd, t) ? ' today' : ''}${has ? ' has' : ''}" href="#/dia/${dk}">${dd.getDate()}</a>`;
    }
  }
  return h + '</div></section>';
}

function viewYear(y) {
  const t = today();
  ctx = t.getFullYear() === y ? t : new Date(y, 0, 1);
  const key = 'year:' + y, doc = load(key, 'year');
  app.innerHTML = header({
    label: `Año · ${y}`, title: String(y), active: 'Año',
    prev: [String(y - 1), `#/anio/${y - 1}`], next: [String(y + 1), `#/anio/${y + 1}`],
  }) + `<section class="year">${Array.from({ length: 12 }, (_, m) => mini(y, m)).join('')}</section>
  <section class="panel pad" data-zone="intent"><h3>Intenciones para ${y}</h3>${inkBox('intent', 'h-md')}</section>`;
  bind(app, key, doc);
  sheet(key, doc);
}

function viewWeek(d) {
  const mo = mon(d), su = addD(mo, 6), t = today();
  ctx = (t >= mo && t <= su) ? t : mo;
  const [iy, iw] = isoWeek(mo);
  const key = 'week:' + K(mo), doc = load(key, 'week');
  const title = mo.getMonth() === su.getMonth() ? `${MES3[mo.getMonth()]} ${mo.getDate()} – ${su.getDate()}`
    : `${MES3[mo.getMonth()]} ${mo.getDate()} – ${MES3[su.getMonth()]} ${su.getDate()}`;
  const pw = addD(mo, -7), nw = addD(mo, 7);
  let rows = '';
  for (let i = 0; i < 7; i++) {
    const dd = addD(mo, i), day = S.get('day:' + K(dd));
    const items = day ? Object.keys(day.hours || {}).map(Number).sort((a, b) => a - b).filter(h => (day.hours[h] || '').trim()).map(h => `<em>${h}:00</em> ${esc(day.hours[h])}`) : [];
    if (day && (day.allday || '').trim()) items.unshift(esc(day.allday));
    rows += `<div class="wrow${i > 4 ? ' we' : ''}${same(dd, t) ? ' today' : ''}" data-zone="d${i}">
      <a class="wdate" href="#/dia/${K(dd)}"><b>${dd.getDate()}</b>${lab(DIA3[i])}</a>
      <div class="wbody">${items.length ? `<div class="wagenda">${items.slice(0, 3).join(' · ')}</div>` : ''}<textarea class="lined" rows="3" data-b="days.${i}"></textarea></div>
    </div>`;
  }
  app.innerHTML = header({
    label: `Semana ${iw} · ${iy}`, title, active: 'Semana',
    prev: ['S' + isoWeek(pw)[1], `#/semana/${K(pw)}`], next: ['S' + isoWeek(nw)[1], `#/semana/${K(nw)}`],
    sub: pill('‹ Volver a ' + MESES[ctx.getMonth()], `#/mes/${KM(ctx)}`),
  }) + `<section class="cols">
    <div class="weekrows">${rows}</div>
    <aside class="side">
      <div class="panel pad strong" data-zone="tasks">${lab('Esta semana')}${checks('tasks', 4)}</div>
      <a class="card slim" href="#/reflexion/${KM(ctx)}">${lab('Mensual')}<b>Reflexión</b><i>→</i></a>
      <div class="panel pad grow" data-zone="notes">${lab('Notas')}${inkBox('notes', 'fill')}</div>
    </aside></section>`;
  bind(app, key, doc);
  sheet(key, doc);
}

function weekStrip(d) {
  const mo = mon(d), t = today();
  return `<div class="strip">${Array.from({ length: 7 }, (_, i) => {
    const dd = addD(mo, i);
    return `<a href="#/${location.hash.startsWith('#/diario') ? 'diario' : 'dia'}/${K(dd)}" class="${same(dd, d) ? 'on' : ''}${same(dd, t) ? ' today' : ''}"><span>${DIA3[i]}</span><b>${dd.getDate()}</b></a>`;
  }).join('')}</div>`;
}

function viewDay(d) {
  ctx = d;
  const key = 'day:' + K(d), doc = load(key, 'day');
  const [iy, iw] = isoWeek(d), pd = addD(d, -1), nd = addD(d, 1);
  const f = x => `${DIA3[wd(x)].toLowerCase()} ${x.getDate()}`;
  let hours = '';
  for (let h = 6; h <= 22; h++) {
    hours += `<label class="hr"><span>${h}:00</span><input type="text" data-b="hours.${h}" enterkeyhint="next"></label>`;
  }
  app.innerHTML = header({
    label: `Día ${doy(d)} · Semana ${iw} · ${iy}`, title: `${DIAS[wd(d)]} ${d.getDate()}`, sup: `${MESES[d.getMonth()]} ${d.getFullYear()}`,
    active: 'Día', prev: [f(pd), `#/dia/${K(pd)}`], next: [f(nd), `#/dia/${K(nd)}`],
    sub: `<span class="row">${pill('‹ Semana ' + iw, `#/semana/${K(mon(d))}`)}${pill('Diario de hoy →', `#/diario/${K(d)}`, true)}</span>${weekStrip(d)}`,
  }) + `<section class="cols">
    <div class="panel pad agenda" data-zone="agenda">
      <div class="ph">${lab('Agenda')}</div>
      <label class="hr all"><span>Todo el día</span><input type="text" data-b="allday"></label>
      ${hours}
    </div>
    <aside class="side">
      <div class="panel pad strong" data-zone="prios">${lab('Tres prioridades')}${checks('prios', 3)}</div>
      <div class="panel pad grow" data-zone="notes">${lab('Notas')}${inkBox('notes', 'fill')}</div>
    </aside></section>`;
  bind(app, key, doc);
  sheet(key, doc);
  swipeDays(d, 'dia');
}

function swipeDays(d, kind) {
  const el = app.querySelector('.title');
  swipe(el, () => go(`#/${kind}/${K(addD(d, 1))}`), () => go(`#/${kind}/${K(addD(d, -1))}`));
}

function viewJournal(d) {
  ctx = d;
  const key = 'journal:' + K(d), doc = load(key, 'journal');
  const [iy, iw] = isoWeek(d), pd = addD(d, -1), nd = addD(d, 1);
  const f = x => `${DIA3[wd(x)].toLowerCase()} ${x.getDate()}`;
  app.innerHTML = header({
    label: `Diario · Día ${doy(d)} · Semana ${iw} · ${iy}`, title: `${DIAS[wd(d)]} ${d.getDate()}`, sup: `${MESES[d.getMonth()]} ${d.getFullYear()}`,
    active: 'Diario', prev: [f(pd), `#/diario/${K(pd)}`], next: [f(nd), `#/diario/${K(nd)}`],
    sub: `<span class="row">${pill('‹ Volver al día', `#/dia/${K(d)}`)}</span>${weekStrip(d)}`,
  }) + `<section class="panel pad scales" data-zone="scales">
      <div>${lab('Cómo me siento')}${scale('mood', 5, 'Difícil', 'Bien')}</div>
      <div>${lab('Energía')}${scale('energy', 5, 'Baja', 'Alta')}</div>
    </section>
    <section class="cols even">
      <div class="panel pad" data-zone="best"><h3>Lo mejor del día</h3><textarea class="lined" rows="4" data-b="best"></textarea></div>
      <div class="panel pad" data-zone="grat"><h3>Agradezco</h3>${[0, 1, 2].map(i => `<label class="gr"><span class="num">${pad(i + 1)}</span><input type="text" data-b="grat.${i}"></label>`).join('')}</div>
    </section>
    <section class="panel pad strong diary" data-zone="diary"><h3 class="it">Querido diario,</h3>${inkBox('text', 'h-lg')}</section>`;
  bind(app, key, doc);
  sheet(key, doc);
  swipeDays(d, 'diario');
}

function viewHabits(y, m) {
  const first = new Date(y, m, 1); ctx = first;
  const key = `habits:${KM(first)}`;
  let doc = load(key, 'habits');
  if (!S.has(key)) {
    const prev = S.get(`habits:${KM(new Date(y, m - 1, 1))}`);
    if (prev && prev.names) doc.names = prev.names.slice();
  }
  const nd = new Date(y, m + 1, 0).getDate(), pm = new Date(y, m - 1, 1), nm = new Date(y, m + 1, 1);
  const render = () => {
    let head = `<div class="hh name">${lab('Hábito')}</div>`;
    for (let i = 1; i <= nd; i++) {
      const dd = new Date(y, m, i);
      head += `<a class="hh${wd(dd) > 4 ? ' we' : ''}${same(dd, today()) ? ' today' : ''}" href="#/dia/${K(dd)}"><span>${DIA1[wd(dd)]}</span><b>${i}</b></a>`;
    }
    let body = '';
    doc.names.forEach((n, hi) => {
      body += `<div class="hname"><input type="text" data-b="names.${hi}" placeholder="Hábito ${hi + 1}"></div>`;
      for (let i = 1; i <= nd; i++) {
        const dd = new Date(y, m, i);
        body += `<button type="button" class="hcell${wd(dd) > 4 ? ' we' : ''}" data-h="${hi}-${i}"><i class="${doc.marks[hi + '-' + i] ? 'on' : ''}"></i></button>`;
      }
    });
    const total = doc.names.length;
    return `<div class="htable" style="--days:${nd}" data-zone="table">${head}${body}</div>
      <div class="hfoot">${total < 15 ? '<button type="button" class="pill" id="addHabit">+ Añadir hábito</button>' : ''}<span class="label">Toca un círculo para marcarlo · fines de semana en tono</span></div>`;
  };
  app.innerHTML = header({
    label: `Complemento · ${MESES[m]} ${y}`, title: 'Habit tracker', active: 'Mes',
    prev: [MES3[pm.getMonth()], `#/habitos/${KM(pm)}`], next: [MES3[nm.getMonth()], `#/habitos/${KM(nm)}`],
    sub: pill('‹ Volver a ' + MESES[m], `#/mes/${KM(first)}`),
  }) + `<section class="panel habits" id="hab"></section>`;
  const host = document.getElementById('hab');
  const paint = () => {
    host.innerHTML = render();
    bind(host, key, doc);
    applyPenFields(); refreshSheet();
    const add = host.querySelector('#addHabit');
    if (add) add.onclick = () => { doc.names.push(''); save(key, doc); paint(); host.querySelectorAll('.hname input')[doc.names.length - 1].focus(); };
  };
  sheet(key, doc);
  host.addEventListener('click', e => {
    const b = e.target.closest('.hcell'); if (!b) return;
    const k = b.dataset.h;
    if (doc.marks[k]) delete doc.marks[k]; else doc.marks[k] = 1;
    b.firstElementChild.classList.toggle('on', !!doc.marks[k]);
    save(key, doc);
  });
  paint();
}

function viewReflect(y, m) {
  const first = new Date(y, m, 1); ctx = first;
  const key = `reflect:${KM(first)}`, doc = load(key, 'reflect');
  const pm = new Date(y, m - 1, 1), nm = new Date(y, m + 1, 1);
  app.innerHTML = header({
    label: `Complemento · ${MESES[m]} ${y}`, title: 'Reflexión', sup: MESES[m], active: 'Mes',
    prev: [MES3[pm.getMonth()], `#/reflexion/${KM(pm)}`], next: [MES3[nm.getMonth()], `#/reflexion/${KM(nm)}`],
    sub: pill('‹ Volver a ' + MESES[m], `#/mes/${KM(first)}`),
  }) + `<section class="panel pad" data-zone="mood">${lab('Ánimo en ' + MESES[m])}${scale('mood', 7, 'Difícil', 'Bien')}</section>
  <section class="grid2">
    <div class="panel pad" data-zone="good"><h3>Lo que fue bien en ${MESES[m].toLowerCase()}</h3><textarea class="lined" rows="8" data-b="good"></textarea></div>
    <div class="panel pad" data-zone="hard"><h3>Lo que me retó</h3><textarea class="lined" rows="8" data-b="hard"></textarea></div>
    <div class="panel pad" data-zone="grat"><h3>Agradezco</h3><textarea class="lined" rows="8" data-b="grat"></textarea></div>
    <div class="panel pad strong" data-zone="next"><h3>En ${MESES[nm.getMonth()].toLowerCase()} voy a…</h3><textarea class="lined" rows="8" data-b="next"></textarea></div>
  </section>`;
  bind(app, key, doc);
  sheet(key, doc);
}

function viewNotes() {
  const notes = S.list('note:').sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  app.innerHTML = header({ label: 'Notas', title: 'Notas', active: 'Notas',
    sub: `<button class="pill strong" id="newNote" type="button">+ Nueva nota</button>` }) +
    (notes.length ? `<section class="notes">${notes.map(r => {
      const n = r.data || {}, dt = new Date(r.updated_at);
      return `<a class="card note" href="#/nota/${r.key.slice(5)}">${lab(`${dt.getDate()} ${MES3[dt.getMonth()]} ${dt.getFullYear()}`)}
        <b>${esc(n.title || 'Sin título')}</b><p>${esc((n.text || '').slice(0, 140)) || (hasInk(n) ? '<em>Nota escrita a mano</em>' : '')}</p></a>`;
    }).join('')}</section>`
      : `<section class="empty panel pad"><h3 class="it">Aún no tienes notas.</h3><p>Crea la primera con «+ Nueva nota». Puedes escribir con el teclado o a mano con el Apple Pencil.</p></section>`);
  document.getElementById('newNote').onclick = () => {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    S.put('note:' + id, DEF.note());
    go('#/nota/' + id);
  };
}

function viewNote(id) {
  const key = 'note:' + id;
  if (!S.has(key)) { go('#/notas'); return; }
  const doc = load(key, 'note');
  app.innerHTML = header({ label: 'Nota', title: 'Nota', active: 'Notas',
    sub: `<span class="row">${pill('‹ Todas las notas', '#/notas')}</span><button class="pill danger" id="delNote" type="button">Eliminar nota</button>` }) +
    `<section class="panel pad strong notepage" data-zone="note"><input class="ntitle" type="text" data-b="title" placeholder="Título">${inkBox('text', 'h-xl')}</section>`;
  bind(app, key, doc);
  sheet(key, doc);
  document.getElementById('delNote').onclick = () => {
    if (confirm('¿Eliminar esta nota? Se borrará también en tus otros dispositivos.')) { pending.delete(key); S.remove(key); go('#/notas'); }
  };
}

function viewSettings() {
  const st = S.status();
  const last = st.last ? new Date(st.last).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }) : 'nunca';
  const label = { local: 'Solo en este dispositivo', off: 'Sin sesión iniciada', syncing: 'Sincronizando…', ok: 'Sincronizada', error: 'Error al sincronizar', offline: 'Sin conexión: se sincroniza al volver' }[st.status];
  let account;
  if (!S.enabled()) {
    account = `<p>La sincronización en la nube aún no está conectada. Mientras tanto, todo se guarda en este dispositivo.</p>`;
  } else if (!S.user()) {
    account = `<form id="auth" class="auth">
      <label>${lab('Correo')}<input type="email" name="email" autocomplete="email" required></label>
      <label>${lab('Contraseña')}<input type="password" name="password" autocomplete="current-password" minlength="6" required></label>
      <div class="row"><button class="pill strong" type="submit" value="in">Entrar</button><button class="pill" type="submit" value="up">Crear cuenta</button></div>
      <p class="msg" id="authMsg"></p></form>`;
  } else {
    account = `<p>Sesión iniciada como <b>${esc(S.user())}</b>.</p>
      <div class="row"><button class="pill strong" id="syncNow" type="button">Sincronizar ahora</button><button class="pill" id="logout" type="button">Cerrar sesión</button></div>`;
  }
  app.innerHTML = header({ label: 'Ajustes', title: 'Ajustes', active: '' }) + `
  <section class="grid2">
    <div class="panel pad"><h3>Sincronización</h3>
      <p class="status s-${st.status}"><i></i>${label}${st.error ? ` · ${esc(st.error)}` : ''}</p>
      <p class="label">Última sincronización: ${esc(last)}</p>${account}</div>
    <div class="panel pad"><h3>Copia de seguridad</h3>
      <p>Descarga todo tu contenido en un archivo, o recupéralo desde una copia.</p>
      <div class="row"><button class="pill strong" id="exp" type="button">Exportar copia</button>
      <label class="pill">Importar copia<input type="file" id="imp" accept="application/json" hidden></label></div>
      <p class="msg" id="bkMsg"></p></div>
    <div class="panel pad"><h3>Instalar en el iPad</h3>
      <p>Abre esta página en Safari, toca <b>Compartir</b> y elige <b>Añadir a pantalla de inicio</b>. Se abrirá a pantalla completa y funciona sin conexión.</p></div>
    <div class="panel pad"><h3>Escribir con el Apple Pencil</h3>
      <p><b>✎ Lápiz</b>: el Pencil escribe en cualquier parte de la agenda. Con el dedo desplazas, abres páginas y tocas un campo para escribir con el teclado. Un toque rápido del Pencil sobre una casilla, un círculo o un botón lo pulsa.<br>
      <b>Borrador</b>: toca la pantalla con <b>dos dedos</b> a la vez para cambiar entre lápiz y borrador (Safari no permite usar el doble toque del Pencil en una web).<br>
      <b>Aa Teclado</b>: el Pencil vuelve a funcionar como un dedo y puedes usar «Escribir a mano» de iPadOS, que convierte tu letra en texto.</p></div>
  </section>`;
  const form = document.getElementById('auth');
  if (form) form.addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(form), msg = document.getElementById('authMsg');
    const up = e.submitter && e.submitter.value === 'up';
    msg.textContent = up ? 'Creando cuenta…' : 'Entrando…';
    try {
      if (up) {
        const r = await S.signUp(fd.get('email'), fd.get('password'));
        if (r === 'confirm') { msg.textContent = 'Te enviamos un correo: confírmalo y luego toca «Entrar».'; return; }
      } else await S.signIn(fd.get('email'), fd.get('password'));
      route();
    } catch (err) { msg.textContent = err.message; }
  });
  const sn = document.getElementById('syncNow'); if (sn) sn.onclick = async () => { await S.sync(true); route(); };
  const lo = document.getElementById('logout'); if (lo) lo.onclick = () => { S.signOut(); route(); };
  document.getElementById('exp').onclick = () => {
    flush();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([S.exportJson()], { type: 'application/json' }));
    a.download = `agenda-copia-${K(today())}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  document.getElementById('imp').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const msg = document.getElementById('bkMsg');
    try { msg.textContent = `Copia importada: ${S.importJson(await f.text())} elementos.`; }
    catch (err) { msg.textContent = err.message; }
  };
}

// ---------- router ----------
function go(h) { if (location.hash === h) route(); else location.hash = h; }
function route() {
  flush();
  unmountSheet();
  const [v, a] = location.hash.replace(/^#\/?/, '').split('/');
  try {
    switch (v) {
      case 'dia': viewDay(P(a)); break;
      case 'diario': viewJournal(P(a)); break;
      case 'semana': viewWeek(P(a)); break;
      case 'mes': viewMonth(P(a)); break;
      case 'anio': viewYear(+a || today().getFullYear()); break;
      case 'habitos': { const d = P(a); viewHabits(d.getFullYear(), d.getMonth()); break; }
      case 'reflexion': { const d = P(a); viewReflect(d.getFullYear(), d.getMonth()); break; }
      case 'notas': viewNotes(); break;
      case 'nota': viewNote(a); break;
      case 'ajustes': viewSettings(); break;
      default: viewMonth(today());
    }
  } catch (e) {
    console.error(e);
    app.innerHTML = `<section class="panel pad"><h3>Algo salió mal</h3><p>${esc(e.message)}</p><a class="pill" href="#/">Volver al calendario</a></section>`;
  }
  applyPenFields();
  const mb = document.getElementById('modeBtn');
  if (mb) mb.onclick = () => setPen(!document.body.classList.contains('pen-mode'), true);
  app.classList.remove('enter'); void app.offsetWidth; app.classList.add('enter');
  window.scrollTo(0, 0);
}

const editing = () => { const a = document.activeElement; return a && /^(INPUT|TEXTAREA)$/.test(a.tagName); };
S.onRemote(() => { if (editing() || isDrawing()) deferredRender = true; else route(); });
const catchUp = () => setTimeout(() => { if (deferredRender && !editing() && !isDrawing()) { deferredRender = false; route(); } }, 300);
document.addEventListener('focusout', catchUp);
document.addEventListener('pointerup', catchUp);
S.onStatus(st => document.querySelectorAll('.syncdot').forEach(el => { el.className = 'syncdot s-' + st.status; }));
addEventListener('hashchange', route);
addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

initToolbar(document.getElementById('inkbar'), () => setPen(false, true));
setPen((localStorage.getItem('agenda.pen2') ?? '1') === '1');
await S.init();
recoverPending();
route();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
