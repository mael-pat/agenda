// Escritura a mano con el Apple Pencil en toda la página.
//
// Cada vista monta una «hoja»: un único lienzo transparente encima de #app que no
// recibe toques (pointer-events: none). Los trazos se guardan por zonas: cada
// elemento con data-zone (un panel, una fila, una celda del calendario) tiene sus
// propios trazos, en píxeles desde su esquina superior izquierda. Así, si el texto
// crece o el iPad gira, cada trazo se mueve con el bloque donde se escribió y
// sigue encima de la misma línea. #app es la zona «page» (todo lo demás).
//
// El lápiz escribe; el dedo desplaza, toca enlaces y abre el teclado. Un toque
// rápido del lápiz sobre un botón, una casilla o un enlace lo pulsa en vez de
// dejar un punto. Tocar con dos dedos cambia entre lápiz y borrador (Safari no
// deja a las webs usar el doble toque del Pencil).
const tool = { color: '#EEE7DA', w: 2.6, eraser: false };
const MAX_PX = 16e6;          // límite de píxeles por lienzo en iPad
const TAP_MS = 280, TAP_PX = 5, ERASE_PX = 11;
let sheet = null;             // { app, doc, onChange, c, ctx, dpr, hist }
let act = null;               // trazo o borrado en curso
let raf = 0;
const toolListeners = new Set();

export const penMode = () => document.body.classList.contains('pen-mode');
export const isDrawing = () => !!act;
export const onTool = fn => toolListeners.add(fn);
const toolChanged = () => toolListeners.forEach(fn => fn(tool));

export function setEraser(on) { tool.eraser = on; toolChanged(); }

// ---------- barra de herramientas ----------
export function initToolbar(tb, onDone) {
  const refresh = () => {
    tb.querySelectorAll('[data-color]').forEach(b => b.classList.toggle('on', !tool.eraser && b.dataset.color === tool.color));
    tb.querySelectorAll('[data-w]').forEach(b => b.classList.toggle('on', !tool.eraser && +b.dataset.w === tool.w));
    tb.querySelector('[data-act="pen"]').classList.toggle('on', !tool.eraser);
    tb.querySelector('[data-act="eraser"]').classList.toggle('on', tool.eraser);
    document.body.classList.toggle('erasing', tool.eraser);
  };
  tb.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.color) { tool.color = b.dataset.color; tool.eraser = false; }
    if (b.dataset.w) { tool.w = +b.dataset.w; tool.eraser = false; }
    if (b.dataset.act === 'pen') tool.eraser = false;
    if (b.dataset.act === 'eraser') tool.eraser = !tool.eraser;
    if (b.dataset.act === 'undo') undo();
    if (b.dataset.act === 'done') onDone();
    toolChanged();
  });
  onTool(refresh);
  refresh();
}

// ---------- hoja de la vista actual ----------
export function mountSheet(app, doc, onChange) {
  unmountSheet();
  app.dataset.zone = 'page';
  const c = document.createElement('canvas');
  c.className = 'sheet';
  app.appendChild(c);
  sheet = { app, doc, onChange, c, ctx: c.getContext('2d'), dpr: 1, hist: [] };
  sheet.ro = new ResizeObserver(refreshSheet);
  sheet.ro.observe(app);
  app.querySelectorAll('[data-zone]').forEach(z => sheet.ro.observe(z));
  refreshSheet();
}

export function unmountSheet() {
  if (!sheet) return;
  sheet.ro.disconnect();
  sheet.c.remove();
  delete sheet.app.dataset.zone;
  sheet = null; act = null;
}

// Vuelve a medir y redibujar (tras cambios de tamaño o de contenido).
export function refreshSheet() {
  if (!sheet || raf) return;
  raf = requestAnimationFrame(() => { raf = 0; if (!sheet) return; resize(); redraw(); });
}

function resize() {
  const { app, c } = sheet;
  const w = app.offsetWidth, h = Math.max(app.offsetHeight, app.scrollHeight);
  if (!w || !h) return;
  let dpr = window.devicePixelRatio || 1;
  if (w * h * dpr * dpr > MAX_PX) dpr = Math.sqrt(MAX_PX / (w * h));
  c.style.width = w + 'px'; c.style.height = h + 'px';
  const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
  if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
  sheet.dpr = dpr;
}

function zones() { return [sheet.app, ...sheet.app.querySelectorAll('[data-zone]')]; }

function geom(el) {
  const a = sheet.app.getBoundingClientRect(), r = el.getBoundingClientRect();
  return { ox: r.left - a.left, oy: r.top - a.top, s: 1 };
}

// Trazos de una zona. «ink» son los trazos antiguos de los recuadros de notas.
function strokesOf(name, create) {
  const d = sheet.doc;
  if (name === 'ink') { if (!Array.isArray(d.ink)) d.ink = []; return d.ink; }
  if (!d.zones || typeof d.zones !== 'object') d.zones = {};
  if (create && !Array.isArray(d.zones[name])) d.zones[name] = [];
  return d.zones[name] || [];
}

function useZone(g) {
  const k = sheet.dpr * g.s;
  sheet.ctx.setTransform(k, 0, 0, k, sheet.dpr * g.ox, sheet.dpr * g.oy);
}

function redraw() {
  const x = sheet.ctx;
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, sheet.c.width, sheet.c.height);
  for (const z of zones()) {
    const list = strokesOf(z.dataset.zone);
    if (!list.length) continue;
    useZone(geom(z));
    for (const s of list) drawStroke(x, s);
  }
  if (act && act.s) { useZone(act.g); drawStroke(x, act.s, true); }
}

// ---------- dibujo (curvas suavizadas por puntos medios, grosor por presión) ----------
const width = (s, a, b) => s.w * (0.35 + ((a[2] + b[2]) / 2) * 1.15);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function piece(x, s, i) {
  const p = s.p, a = p[i - 1], b = p[i];
  const from = i === 1 ? a : mid(p[i - 2], a), to = mid(a, b);
  x.lineWidth = width(s, a, b);
  x.beginPath(); x.moveTo(from[0], from[1]); x.quadraticCurveTo(a[0], a[1], to[0], to[1]); x.stroke();
}
function tail(x, s) {
  const p = s.p, n = p.length;
  if (n < 2) return;
  const a = p[n - 2], b = p[n - 1], m = mid(a, b);
  x.lineWidth = width(s, a, b);
  x.beginPath(); x.moveTo(m[0], m[1]); x.lineTo(b[0], b[1]); x.stroke();
}
function dot(x, s) {
  const p = s.p[0];
  x.fillStyle = s.c; x.beginPath(); x.arc(p[0], p[1], s.w * (0.35 + p[2] * 0.6), 0, Math.PI * 2); x.fill();
}
function style(x, s) { x.strokeStyle = s.c; x.lineCap = 'round'; x.lineJoin = 'round'; }
function drawStroke(x, s, live) {
  if (!s.p || !s.p.length) return;
  if (s.p.length === 1) { dot(x, s); return; }
  style(x, s);
  for (let i = 1; i < s.p.length; i++) piece(x, s, i);
  if (!live) tail(x, s);
}

// ---------- entrada del lápiz ----------
const appPoint = e => { const a = sheet.app.getBoundingClientRect(); return [e.clientX - a.left, e.clientY - a.top]; };
const toZone = (g, xy, pr) => [Math.round((xy[0] - g.ox) / g.s * 10) / 10, Math.round((xy[1] - g.oy) / g.s * 10) / 10, Math.round(pr * 100) / 100];
const pressure = e => (e.pressure > 0 ? e.pressure : 0.5);

function zoneAt(target) {
  if (!sheet || !target || !target.closest || target.closest('#inkbar')) return null;
  const z = target.closest('[data-zone]');
  return z && sheet.app.contains(z) ? z : null;
}

function down(e) {
  if (e.pointerType !== 'pen') { unlockField(e); return; }
  if (!penMode()) return;
  const z = zoneAt(e.target);
  if (!z) return;
  e.preventDefault(); e.stopPropagation();
  const xy = appPoint(e);
  act = { id: e.pointerId, t0: e.timeStamp, xy0: xy, far: 0, x: e.clientX, y: e.clientY };
  if (tool.eraser) {
    act.erase = zones().map(el => ({ name: el.dataset.zone, g: geom(el) }));
    act.removed = [];
    eraseAt(xy);
  } else {
    const g = geom(z);
    act.g = g; act.zone = z.dataset.zone;
    act.s = { c: tool.color, w: Math.round(tool.w / g.s * 100) / 100, p: [toZone(g, xy, pressure(e))] };
  }
  hover(null);
}

function move(e) {
  if (e.pointerType !== 'pen') return;
  if (!act || e.pointerId !== act.id) { if (penMode() && !e.buttons) hover(e); return; }
  e.preventDefault();
  const evs = (e.getCoalescedEvents && e.getCoalescedEvents().length) ? e.getCoalescedEvents() : [e];
  for (const ev of evs) {
    const xy = appPoint(ev);
    act.far = Math.max(act.far, Math.hypot(xy[0] - act.xy0[0], xy[1] - act.xy0[1]));
    if (act.erase) { eraseAt(xy); continue; }
    const p = toZone(act.g, xy, pressure(ev)), s = act.s, a = s.p[s.p.length - 1];
    if (Math.hypot(p[0] - a[0], p[1] - a[1]) * act.g.s < 0.7) continue;
    s.p.push(p);
    useZone(act.g); style(sheet.ctx, s); piece(sheet.ctx, s, s.p.length - 1);
  }
}

function up(e) {
  if (!act || e.pointerId !== act.id) return;
  e.preventDefault();
  const a = act; act = null;
  const tap = e.type === 'pointerup' && e.timeStamp - a.t0 < TAP_MS && a.far < TAP_PX;
  // Un toque rápido sobre algo pulsable lo pulsa (casillas, círculos, pestañas…).
  const press = () => {
    const el = document.elementFromPoint(a.x, a.y);
    const hit = el && el.closest('a:not(.dc), button, input[type=checkbox], select');
    if (!hit || hit.closest('#inkbar')) return false;
    hit.click(); return true;
  };
  if (a.erase) {
    if (a.removed.length) { sheet.hist.push({ t: 'del', items: a.removed }); sheet.onChange(); }
    else if (tap) press();
    return;
  }
  if (e.type === 'pointercancel') { redraw(); return; }
  if (tap && press()) { redraw(); return; }
  const s = a.s;
  if (s.p.length === 1) { useZone(a.g); dot(sheet.ctx, s); }
  else { useZone(a.g); style(sheet.ctx, s); tail(sheet.ctx, s); }
  strokesOf(a.zone, true).push(s);
  sheet.hist.push({ t: 'add', zone: a.zone, s });
  sheet.onChange();
}

// ---------- borrador ----------
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function eraseAt(xy) {
  let hit = false;
  for (const { name, g } of act.erase) {
    const list = strokesOf(name);
    if (!list.length) continue;
    const p = [(xy[0] - g.ox) / g.s, (xy[1] - g.oy) / g.s], r = ERASE_PX / g.s;
    for (let i = list.length - 1; i >= 0; i--) {
      const s = list[i], lim = r + s.w / 2;
      const touched = s.p.length === 1 ? Math.hypot(p[0] - s.p[0][0], p[1] - s.p[0][1]) < lim
        : s.p.some((q, j) => j > 0 && segDist(p, s.p[j - 1], q) < lim);
      if (touched) { act.removed.push({ zone: name, s }); list.splice(i, 1); hit = true; }
    }
  }
  if (hit) redraw();
}

export function undo() {
  if (!sheet) return;
  const h = sheet.hist.pop();
  if (!h) return;
  if (h.t === 'add') { const l = strokesOf(h.zone), i = l.indexOf(h.s); if (i >= 0) l.splice(i, 1); }
  else for (const it of h.items) strokesOf(it.zone, true).push(it.s);
  redraw(); sheet.onChange();
}

// ---------- puntero flotante del Pencil (iPad con hover) ----------
let cur = null, curT = 0;
function hover(e) {
  if (!cur) { cur = document.createElement('div'); cur.className = 'pencur'; document.body.appendChild(cur); }
  clearTimeout(curT);
  if (!e || !zoneAt(e.target)) { cur.style.opacity = 0; return; }
  const r = tool.eraser ? ERASE_PX * 2 : Math.max(6, tool.w * 2.4);
  cur.style.cssText = `opacity:1;width:${r}px;height:${r}px;transform:translate(${e.clientX - r / 2}px,${e.clientY - r / 2}px);` +
    (tool.eraser ? 'border:1.5px solid #C9A766;background:transparent' : `background:${tool.color}`);
  curT = setTimeout(() => { cur.style.opacity = 0; }, 600);
}

// ---------- campos de texto en modo lápiz ----------
// Con el lápiz activo los campos quedan de solo lectura para que el Pencil escriba
// tinta encima (y no la escritura a mano de iPadOS). El dedo los desbloquea.
const FIELDS = 'input:not([type=checkbox]):not([type=file]):not([type=email]):not([type=password]), textarea';
export function applyPenFields() {
  const on = penMode() && sheet;
  document.querySelectorAll('#app ' + FIELDS.split(', ').join(', #app ')).forEach(el => {
    if (on && el.closest('[data-zone]')) { if (document.activeElement !== el) el.readOnly = true; el.dataset.pr = '1'; }
    else if (el.dataset.pr) { el.readOnly = false; delete el.dataset.pr; }
  });
}
function unlockField(e) {
  const el = e.target && e.target.closest && e.target.closest('[data-pr]');
  if (el) el.readOnly = false;
}
document.addEventListener('focusout', e => {
  const el = e.target;
  if (el && el.dataset && el.dataset.pr && penMode()) el.readOnly = true;
});

// ---------- gestos ----------
// Evita que el lápiz desplace la página o enfoque campos mientras escribe.
function blockStylus(e) {
  if (!penMode() || !sheet) return;
  if (e.type === 'touchmove' && act) { e.preventDefault(); return; }
  for (const t of e.changedTouches) if (t.touchType === 'stylus' && zoneAt(e.target)) { e.preventDefault(); return; }
}
document.addEventListener('touchstart', blockStylus, { capture: true, passive: false });
document.addEventListener('touchmove', blockStylus, { capture: true, passive: false });

// Toque con dos dedos: cambia entre lápiz y borrador.
let two = null;
document.addEventListener('touchstart', e => {
  const fingers = [...e.touches].filter(t => t.touchType !== 'stylus');
  if (fingers.length === 2 && fingers.length === e.touches.length) {
    two = { t: e.timeStamp, pts: fingers.map(t => [t.identifier, t.clientX, t.clientY]), ok: true };
  } else if (e.touches.length > 2) two = null;
}, { capture: true, passive: true });
document.addEventListener('touchmove', e => {
  if (!two) return;
  for (const t of e.touches) {
    const p = two.pts.find(q => q[0] === t.identifier);
    if (p && Math.hypot(t.clientX - p[1], t.clientY - p[2]) > 12) two.ok = false;
  }
}, { capture: true, passive: true });
document.addEventListener('touchend', e => {
  if (!two || e.touches.length) return;
  const g = two; two = null;
  if (g.ok && e.timeStamp - g.t < 350 && penMode()) {
    setEraser(!tool.eraser);
    toast(tool.eraser ? 'Borrador' : 'Lápiz');
  }
}, { capture: true, passive: true });

let toastEl = null, toastT = 0;
export function toast(msg) {
  if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'toast'; document.body.appendChild(toastEl); }
  toastEl.textContent = msg; toastEl.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), 900);
}

document.addEventListener('pointerdown', down, true);
document.addEventListener('pointermove', move, true);
document.addEventListener('pointerup', up, true);
document.addEventListener('pointercancel', up, true);
document.addEventListener('scroll', e => { if (e.target !== document) refreshSheet(); }, true);
