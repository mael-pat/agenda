// Escritura a mano con Apple Pencil (Pointer Events con presión).
// Los trazos se guardan en un sistema de 1000 unidades de ancho, así se ven
// igual en vertical, en horizontal y en cualquier dispositivo.
const tool = { color: '#EEE7DA', w: 2.6, eraser: false };
let lastArea = null;

export const penMode = () => document.body.classList.contains('pen-mode');

export function initToolbar(tb, onDone) {
  const refresh = () => {
    tb.querySelectorAll('[data-color]').forEach(b => b.classList.toggle('on', !tool.eraser && b.dataset.color === tool.color));
    tb.querySelectorAll('[data-w]').forEach(b => b.classList.toggle('on', !tool.eraser && +b.dataset.w === tool.w));
    tb.querySelector('[data-act="eraser"]').classList.toggle('on', tool.eraser);
  };
  tb.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.color) { tool.color = b.dataset.color; tool.eraser = false; }
    if (b.dataset.w) { tool.w = +b.dataset.w; tool.eraser = false; }
    if (b.dataset.act === 'eraser') tool.eraser = !tool.eraser;
    if (b.dataset.act === 'undo' && lastArea) lastArea.undo();
    if (b.dataset.act === 'done') onDone();
    refresh();
  });
  refresh();
}

export class InkArea {
  constructor(host, strokes, onChange) {
    this.host = host; this.strokes = strokes; this.onChange = onChange; this.hist = [];
    const c = this.c = document.createElement('canvas');
    c.className = 'ink';
    host.appendChild(c);
    this.ctx = c.getContext('2d');
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    c.addEventListener('pointerdown', e => this.down(e));
    c.addEventListener('pointermove', e => this.move(e));
    c.addEventListener('pointerup', e => this.up(e));
    c.addEventListener('pointercancel', e => this.up(e));
    // Evita que el lápiz desplace la página mientras se escribe (el dedo sí desplaza).
    const stopStylus = e => { for (const t of e.touches) if (t.touchType === 'stylus') { e.preventDefault(); return; } };
    c.addEventListener('touchstart', stopStylus, { passive: false });
    c.addEventListener('touchmove', stopStylus, { passive: false });
  }
  resize() {
    const r = this.host.getBoundingClientRect();
    if (!r.width) return;
    const dpr = window.devicePixelRatio || 1;
    this.c.width = Math.round(r.width * dpr);
    this.c.height = Math.round(r.height * dpr);
    this.s = r.width / 1000;
    this.ctx.setTransform(dpr * this.s, 0, 0, dpr * this.s, 0, 0);
    this.redraw();
  }
  pt(e) {
    const r = this.c.getBoundingClientRect();
    const p = e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5;
    return [Math.round((e.clientX - r.left) / this.s * 10) / 10,
            Math.round((e.clientY - r.top) / this.s * 10) / 10,
            Math.round(p * 100) / 100];
  }
  down(e) {
    if (e.pointerType === 'touch' || !penMode()) return;
    e.preventDefault();
    this.c.setPointerCapture(e.pointerId);
    lastArea = this;
    if (tool.eraser) { this.erasing = true; this.erased = []; this.eraseAt(this.pt(e)); return; }
    this.cur = { c: tool.color, w: Math.round(tool.w / this.s * 100) / 100, p: [this.pt(e)] };
  }
  move(e) {
    if (this.erasing) { this.eraseAt(this.pt(e)); return; }
    if (!this.cur) return;
    const evs = (e.getCoalescedEvents && e.getCoalescedEvents().length) ? e.getCoalescedEvents() : [e];
    for (const ev of evs) {
      const p = this.pt(ev), a = this.cur.p[this.cur.p.length - 1];
      if (Math.hypot(p[0] - a[0], p[1] - a[1]) < 0.8) continue;
      this.cur.p.push(p);
      this.seg(this.cur, a, p);
    }
  }
  up() {
    if (this.erasing) {
      this.erasing = false;
      if (this.erased.length) { this.hist.push({ t: 'del', items: this.erased }); this.onChange(); }
      return;
    }
    if (!this.cur) return;
    const s = this.cur; this.cur = null;
    if (s.p.length === 1) this.dot(s);
    this.strokes.push(s);
    this.hist.push({ t: 'add', s });
    this.onChange();
  }
  eraseAt(p) {
    const r = 9 / this.s;
    let hit = false;
    for (let i = this.strokes.length - 1; i >= 0; i--) {
      const s = this.strokes[i];
      if (s.p.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < r + s.w)) {
        this.erased.push(s); this.strokes.splice(i, 1); hit = true;
      }
    }
    if (hit) this.redraw();
  }
  undo() {
    const h = this.hist.pop();
    if (!h) return;
    if (h.t === 'add') { const i = this.strokes.indexOf(h.s); if (i >= 0) this.strokes.splice(i, 1); }
    else this.strokes.push(...h.items);
    this.redraw(); this.onChange();
  }
  seg(s, a, b) {
    const x = this.ctx;
    x.strokeStyle = s.c; x.lineCap = 'round'; x.lineJoin = 'round';
    x.lineWidth = s.w * (0.35 + ((a[2] + b[2]) / 2) * 1.15);
    x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke();
  }
  dot(s) {
    const x = this.ctx, p = s.p[0];
    x.fillStyle = s.c; x.beginPath(); x.arc(p[0], p[1], s.w * 0.6, 0, Math.PI * 2); x.fill();
  }
  redraw() {
    const x = this.ctx;
    x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, this.c.width, this.c.height); x.restore();
    for (const s of this.strokes) {
      if (s.p.length === 1) this.dot(s);
      for (let i = 1; i < s.p.length; i++) this.seg(s, s.p[i - 1], s.p[i]);
    }
  }
  destroy() { this.ro.disconnect(); if (lastArea === this) lastArea = null; }
}
