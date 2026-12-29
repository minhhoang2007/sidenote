import * as pdfjs from 'pdfjs-dist';
import { Viewer } from './base.js';
import { h, clamp, dialog } from './dom.js';

pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
const NS = 'http://www.w3.org/2000/svg';
export const COLORS = { yellow: '#ffd94d', green: '#7dde99', blue: '#7dc4ff', pink: '#ff99c2' };
export const INKS = { yellow: '#d99900', green: '#1c8a4a', blue: '#1f70d1', pink: '#d6336b' };

const svg = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

function noteDialog({ title, value = '', removable = false }) {
  return new Promise((resolve) => {
    const field = h('textarea', { class: 'notefield', rows: 4, value, placeholder: 'Write a note', 'aria-label': title });
    field.value = value;
    const done = (v) => { d.close(); d.remove(); resolve(v); };
    const d = h('dialog', { oncancel: (e) => { e.preventDefault(); done(null); } },
      h('form', { onsubmit: (e) => { e.preventDefault(); done(field.value); } },
        h('h2', {}, title),
        field,
        h('div', { class: 'row' },
          removable && h('button', { type: 'button', class: 'btn danger', style: 'margin-right:auto', onclick: () => done('') }, 'Delete'),
          h('button', { type: 'button', class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { type: 'submit', class: 'btn main' }, 'Save'))));
    document.body.append(d);
    d.showModal();
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
}

const fillers = new Map();
let before = null;
const settle = () => { for (const [layer, end] of fillers) { layer.append(end); end.style.cssText = ''; layer.classList.remove('selecting'); } };
document.addEventListener('pointerup', settle);
addEventListener('blur', settle);
document.addEventListener('selectionchange', () => {
  const sel = getSelection();
  for (const layer of fillers.keys()) if (!layer.isConnected) fillers.delete(layer);
  if (!sel.rangeCount || sel.isCollapsed) { settle(); before = null; return; }
  const range = sel.getRangeAt(0);
  let busy = false;
  for (const layer of fillers.keys()) { const on = range.intersectsNode(layer); layer.classList.toggle('selecting', on); busy ||= on; }
  if (!busy) return;
  const atStart = before && (range.compareBoundaryPoints(Range.END_TO_END, before) === 0 || range.compareBoundaryPoints(Range.START_TO_END, before) === 0);
  let at = atStart ? range.startContainer : range.endContainer;
  if (at.nodeType === 3) at = at.parentNode;
  if (!atStart && range.endOffset === 0) {
    do { while (at && !at.previousSibling) at = at.parentNode; at = at?.previousSibling; } while (at && !at.childNodes.length);
  }
  const layer = at?.parentElement?.closest('.textLayer');
  const end = fillers.get(layer);
  if (end) {
    end.style.cssText = `width:${layer.clientWidth}px;height:${layer.clientHeight}px;user-select:text`;
    at.parentElement.insertBefore(end, atStart ? at : at.nextSibling);
  }
  before = range.cloneRange();
});

export class PdfView extends Viewer {
  constructor() {
    super();
    this.kind = 'pdf';
    this.el.classList.add('pdf');
    this.marks = [];
    this.undoStack = [];
    this.redoStack = [];
    this.tool = 'select';
    this.color = 'yellow';
    this.rots = {};
    this.fit = true;
    this.scale = 1;
    this.shown = new Map();
    this.metaInfo = {};
  }

  async load(data) {
    this.task = pdfjs.getDocument({
      data, cMapUrl: '/vendor/cmaps/', standardFontDataUrl: '/vendor/standard_fonts/', wasmUrl: '/vendor/wasm/', iccUrl: '/vendor/iccs/',
      isEvalSupported: false, enableXfa: false,
    });
    this.task.onPassword = (update, reason) => {
      dialog({ title: reason === 2 ? 'That password did not work' : 'This PDF is locked', text: 'Enter the password to open it.', input: { type: 'password' }, choices: [{ label: 'Open' }] })
        .then((p) => (p === null ? this.task.destroy() : update(p)));
    };
    const doc = this.doc = await this.task.promise;
    const [labels, md] = await Promise.all([doc.getPageLabels().catch(() => null), doc.getMetadata().catch(() => null)]);
    if (md?.info) this.metaInfo = { title: md.info.Title || '', author: md.info.Author || '', creator: md.info.Creator || '' };
    const first = await doc.getPage(1);
    const size = (p) => { const v = p.getViewport({ scale: 1, rotation: 0 }); return { w: v.width, h: v.height, rot: p.rotate }; };
    const s0 = size(first);
    for (let n = 1; n <= doc.numPages; n++) {
      const printed = labels?.[n - 1];
      const u = { n, label: `p. ${n}`, printed: printed && printed !== String(n) ? printed : '', text: '', size: { ...s0 }, el: h('div', { class: 'page', 'data-u': String(n) }) };
      this.units.push(u);
      this.el.append(u.el);
    }
    this.watch = new IntersectionObserver((es) => {
      for (const e of es) {
        const n = Number(e.target.dataset.u);
        if (e.isIntersecting) this.show(n); else this.hide(n);
      }
    }, { root: this.el, rootMargin: '900px 0px' });
    this.resize = new ResizeObserver(() => { if (this.fit && this.el.clientWidth && Math.abs(this.el.clientWidth - this.lastWidth) > 4) this.setZoom('fit'); });
    this.el.addEventListener('pointerdown', (e) => this.down(e));
    this.textReady = this.readAll(size);
    this.readOutline();
  }

  start() {
    this.setZoom('fit');
    for (const u of this.units) this.watch.observe(u.el);
    this.resize.observe(this.el);
  }

  async readAll(size) {
    for (const u of this.units) {
      if (this.dead) return;
      try {
        const page = await this.doc.getPage(u.n);
        const s = size(page);
        if (Math.abs(s.w - u.size.w) > 0.5 || Math.abs(s.h - u.size.h) > 0.5 || s.rot !== u.size.rot) {
          const pos = this.position();
          u.size = s;
          this.layout(u);
          if (pos.n > u.n) super.restore(pos);
        }
        const tc = await page.getTextContent();
        let out = '';
        for (const it of tc.items) if (it.str !== undefined) out += it.str + (it.hasEOL ? '\n' : '');
        u.text = out;
      } catch {}
    }
    this.scanned = this.units.reduce((n, u) => n + u.text.trim().length, 0) < this.units.length * 25;
    this.ontext?.();
  }

  async readOutline() {
    const top = await this.doc.getOutline().catch(() => null);
    const walk = async (items, depth) => {
      for (const it of items) {
        const n = await this.destPage(it.dest);
        if (n) this.outline.push({ title: it.title, n, depth });
        if (it.items?.length && depth < 4) await walk(it.items, depth + 1);
      }
    };
    if (top) await walk(top, 0);
    this.onoutline?.();
  }

  async destPage(dest) {
    try {
      const d = typeof dest === 'string' ? await this.doc.getDestination(dest) : dest;
      if (!d) return 0;
      return typeof d[0] === 'number' ? d[0] + 1 : (await this.doc.getPageIndex(d[0])) + 1;
    } catch { return 0; }
  }

  rot(u) {
    const r = this.rots[String(u.n)];
    return r !== undefined ? ((r % 360) + 360) % 360 : u.size.rot;
  }

  position() {
    const pos = super.position();
    const rot = {};
    for (const u of this.units) {
      const now = this.rot(u);
      if (now !== u.size.rot) rot[String(u.n)] = now;
    }
    if (Object.keys(rot).length) pos.rot = rot;
    return pos;
  }

  restore(s = {}) {
    if (s?.rot && typeof s.rot === 'object') {
      this.rots = { ...s.rot };
      for (const u of this.units) this.layout(u);
      if (this.fit && this.el.clientWidth) this.setZoom('fit');
      else this.redraw();
    }
    super.restore(s);
  }

  layout(u) {
    const side = this.rot(u) % 180 !== 0;
    u.el.style.width = `${(side ? u.size.h : u.size.w) * this.scale}px`;
    u.el.style.height = `${(side ? u.size.w : u.size.h) * this.scale}px`;
  }

  setZoom(z) {
    const pos = this.units[0]?.el.offsetHeight ? super.position() : null;
    this.fit = z === 'fit';
    this.lastWidth = this.el.clientWidth;
    if (this.fit) {
      const u = this.unit(pos?.n || 1);
      const w = this.rot(u) % 180 ? u.size.h : u.size.w;
      this.scale = clamp((this.el.clientWidth - 30) / w, 0.3, 2.4);
    } else this.scale = clamp(z, 0.3, 5);
    for (const u of this.units) this.layout(u);
    if (pos) super.restore(pos);
    this.redraw();
    this.onmove?.();
  }

  zoomBy(f) { this.setZoom(this.scale * f); }

  rotate(delta = -90) {
    const n = this.current();
    const u = this.unit(n);
    if (!u) return;
    this.rots[String(n)] = (this.rot(u) + delta + 360) % 360;
    if (this.fit) this.setZoom('fit');
    else {
      this.layout(u);
      if (this.shown.has(n)) { this.hide(n); this.show(n); }
    }
    this.onrotate?.(n);
    this.onmove?.();
  }

  pageSizeMm(n = this.current()) {
    const u = this.unit(n);
    if (!u) return '';
    const side = this.rot(u) % 180 !== 0;
    const w = side ? u.size.h : u.size.w;
    const hh = side ? u.size.w : u.size.h;
    return `${Math.round(w * 0.352778)} × ${Math.round(hh * 0.352778)} mm`;
  }

  redraw() { for (const n of [...this.shown.keys()]) { this.hide(n); this.show(n); } }

  hide(n) {
    const s = this.shown.get(n);
    if (!s) return;
    s.dead = true;
    s.render?.cancel();
    this.shown.delete(n);
    this.unit(n).el.replaceChildren();
  }

  show(n) {
    if (this.shown.has(n) || this.dead) return;
    const s = {};
    this.shown.set(n, s);
    s.done = this.paint(n, s).catch((e) => { if (e?.name !== 'RenderingCancelledException') console.error(e); });
  }

  async ready(n) {
    this.show(n);
    await this.shown.get(n)?.done;
  }

  async paint(n, s) {
    const u = this.unit(n);
    const page = await this.doc.getPage(n);
    if (s.dead) return;
    const viewport = page.getViewport({ scale: this.scale, rotation: this.rot(u) });
    const dpr = Math.min(devicePixelRatio || 1, 3, Math.sqrt(24e6 / (viewport.width * viewport.height)));
    const canvas = h('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    const text = h('div', { class: 'textLayer' });
    text.style.setProperty('--total-scale-factor', this.scale);
    text.style.setProperty('--scale-round-x', '1px');
    text.style.setProperty('--scale-round-y', '1px');
    u.el.replaceChildren(canvas, text);
    this.drawMarks(u);
    this.drawSnips(u);
    s.render = page.render({ canvas, viewport, transform: dpr === 1 ? null : [dpr, 0, 0, dpr, 0, 0] });
    const layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport });
    await Promise.all([s.render.promise, layer.render()]);
    if (s.dead) return;
    const end = h('div', { class: 'endOfContent' });
    text.append(end);
    fillers.set(text, end);
    for (const a of await page.getAnnotations()) {
      if (a.subtype !== 'Link' || (!a.url && !a.dest) || s.dead) continue;
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect);
      const link = h('a', {
        class: 'plink', style: `left:${Math.min(x1, x2)}px;top:${Math.min(y1, y2)}px;width:${Math.abs(x2 - x1)}px;height:${Math.abs(y2 - y1)}px`,
        title: a.url || 'Go to page', target: a.url ? '_blank' : null, rel: 'noreferrer', href: a.url || '#',
      });
      if (!a.url) link.onclick = async (e) => { e.preventDefault(); const p = await this.destPage(a.dest); if (p) this.goto(p); };
      text.append(link);
    }
    if (this.query && !s.dead) this.paintFind();
  }

  textEl(u) { return u.el.querySelector('.textLayer'); }

  toView(x, y, rot) { return rot === 90 ? [1 - y, x] : rot === 180 ? [1 - x, 1 - y] : rot === 270 ? [y, 1 - x] : [x, y]; }
  toPage(x, y, rot) { return this.toView(x, y, (360 - rot) % 360); }
  turnRect(r, fn) {
    const [ax, ay] = fn(r.x, r.y);
    const [bx, by] = fn(r.x + r.w, r.y + r.h);
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by) };
  }
  viewRect(r, u) { const rot = u ? this.rot(u) : this.rot(this.units[0]); return this.turnRect(r, (x, y) => this.toView(x, y, rot)); }
  storeRect(r, u) { return this.turnRect(r, (x, y) => this.toPage(x, y, this.rot(u))); }
  pointOn(u, e) {
    const b = u.el.getBoundingClientRect();
    return this.toPage(clamp((e.clientX - b.left) / b.width, 0, 1), clamp((e.clientY - b.top) / b.height, 0, 1), this.rot(u));
  }

  async snip(box) {
    const u = this.unitAt(box);
    if (!u) return null;
    const b = u.el.getBoundingClientRect();
    const left = Math.max(box.left, b.left);
    const top = Math.max(box.top, b.top);
    const cut = new DOMRect(left, top, Math.min(box.right, b.right) - left, Math.min(box.bottom, b.bottom) - top);
    if (cut.width < 2 || cut.height < 2) return null;
    const f = this.fraction(u, cut);
    return { n: u.n, label: u.label, rect: this.storeRect(f, u), text: this.textIn(u, cut), image: await this.picture(u, f, 1500) };
  }

  async picture(u, f, longSide, type = 'image/png') {
    const page = await this.doc.getPage(u.n);
    const base = page.getViewport({ scale: 1, rotation: this.rot(u) });
    const w = base.width * f.w;
    const hh = base.height * f.h;
    const scale = Math.min(longSide / Math.max(w, hh), 5);
    const viewport = page.getViewport({ scale, rotation: this.rot(u), offsetX: -f.x * base.width * scale, offsetY: -f.y * base.height * scale });
    const canvas = h('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(hh * scale));
    await page.render({ canvas, viewport }).promise;
    return canvas.toDataURL(type, 0.82);
  }

  cover() { return this.picture(this.unit(1), { x: 0, y: 0, w: 1, h: 1 }, 560, 'image/jpeg'); }
  pageImage(n) { return this.picture(this.unit(n), { x: 0, y: 0, w: 1, h: 1 }, 1200, 'image/jpeg'); }

  textIn(u, cut) {
    const out = [];
    let lastTop = null;
    for (const s of this.textEl(u)?.querySelectorAll('span:not(.markedContent)') || []) {
      if (!s.textContent) continue;
      const r = s.getBoundingClientRect();
      const cy = (r.top + r.bottom) / 2;
      if (cy < cut.top || cy > cut.bottom || r.right < cut.left || r.left > cut.right || !r.width) continue;
      const len = s.textContent.length;
      const from = Math.round(clamp((cut.left - r.left) / r.width, 0, 1) * len);
      const to = Math.round(clamp((cut.right - r.left) / r.width, 0, 1) * len);
      if (lastTop !== null && Math.abs(r.top - lastTop) > r.height * 0.6) out.push('\n');
      lastTop = r.top;
      out.push(s.textContent.slice(from, to));
    }
    return out.join(' ').replace(/ *\n */g, '\n').trim();
  }

  setTool(tool) { this.tool = tool; this.el.dataset.tool = tool; }

  change(fn) {
    this.undoStack.push(JSON.stringify(this.marks));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack.length = 0;
    fn();
    this.changed();
  }

  undo() {
    const last = this.undoStack.pop();
    if (!last) return;
    this.redoStack.push(JSON.stringify(this.marks));
    this.marks = JSON.parse(last);
    this.changed();
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify(this.marks));
    this.marks = JSON.parse(next);
    this.changed();
  }

  changed(pageN = this.current()) {
    for (const n of this.shown.keys()) this.drawMarks(this.unit(n));
    this.onmarks?.(this.marks, pageN);
  }

  drawMarks(u) {
    u.el.querySelectorAll(':scope > .inks, :scope > .pin').forEach((e) => e.remove());
    const rot = this.rot(u);
    const root = svg('svg', { class: 'inks', viewBox: '0 0 1000 1000', preserveAspectRatio: 'none' });
    for (const m of this.marks) {
      if (m.n !== u.n) continue;
      if (m.type === 'note') {
        const [x, y] = this.toView(m.x, m.y, rot);
        u.el.append(h('button', {
          class: 'pin', type: 'button', style: `left:${x * 100}%;top:${y * 100}%;--c:${COLORS[m.color] || COLORS.yellow}`, title: m.text, 'aria-label': `Note: ${m.text}`,
          onclick: () => (this.tool === 'erase' ? this.change(() => { this.marks = this.marks.filter((k) => k !== m); }) : this.editNote(m)),
        }));
      } else if (m.type === 'pen') {
        root.append(svg('polyline', {
          points: (m.points || []).map(([x, y]) => this.toView(x, y, rot).map((v) => (v * 1000).toFixed(1)).join(',')).join(' '),
          fill: 'none', stroke: INKS[m.color] || INKS.yellow, 'stroke-width': Math.max(1.2, 2 * this.scale), 'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        }));
      } else {
        for (const r0 of m.rects || []) {
          const r = this.viewRect(r0, u);
          const a = { x: r.x * 1000, y: r.y * 1000, width: r.w * 1000, height: r.h * 1000, fill: COLORS[m.color] || COLORS.yellow, class: 'hl' };
          if (m.type === 'underline') {
            const t = 1.6 * this.scale / ((rot % 180 ? u.el.offsetWidth : u.el.offsetHeight) || 800) * 1000;
            a.fill = INKS[m.color] || INKS.yellow;
            a.class = '';
            if (rot === 0) { a.y += a.height; a.height = t; } else if (rot === 90) { a.x -= t; a.width = t; } else if (rot === 180) { a.y -= t; a.height = t; } else { a.x += a.width; a.width = t; }
          }
          root.append(svg('rect', a));
        }
      }
    }
    const anchor = u.el.querySelector('.textLayer');
    if (anchor) anchor.before(root); else u.el.append(root);
  }

  async editNote(m) {
    const text = await noteDialog({ title: 'Note', value: m.text || '', removable: true });
    if (text === null) return;
    this.change(() => {
      if (text.trim()) m.text = text.trim();
      else this.marks = this.marks.filter((k) => k !== m);
    });
  }

  markSelection(type, color = this.color) {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const add = [];
    for (const n of this.shown.keys()) {
      const u = this.unit(n);
      const layer = this.textEl(u);
      if (!layer || !range.intersectsNode(layer)) continue;
      const lines = [];
      const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!range.intersectsNode(t) || !t.data.trim()) continue;
        const r = document.createRange();
        r.setStart(t, t === range.startContainer ? range.startOffset : 0);
        r.setEnd(t, t === range.endContainer ? range.endOffset : t.length);
        const b = r.getBoundingClientRect();
        if (b.width < 1 || b.height < 1) continue;
        const l = lines.find((k) => Math.min(k.bottom, b.bottom) - Math.max(k.top, b.top) > Math.min(k.bottom - k.top, b.height) * 0.5 && b.left - k.right < b.height * 2 && k.left - b.right < b.height * 2);
        if (l) { l.left = Math.min(l.left, b.left); l.right = Math.max(l.right, b.right); l.top = Math.min(l.top, b.top); l.bottom = Math.max(l.bottom, b.bottom); }
        else lines.push({ left: b.left, right: b.right, top: b.top, bottom: b.bottom });
      }
      const rects = lines.map((l) => this.storeRect(this.fraction(u, new DOMRect(l.left, l.top, l.right - l.left, l.bottom - l.top)), u));
      if (rects.length) add.push({ type, n, color, rects });
    }
    if (add.length) this.change(() => this.marks.push(...add));
    sel.removeAllRanges();
    return add.length > 0;
  }

  down(e) {
    if (e.button !== 0 || !['pen', 'erase', 'note'].includes(this.tool) || e.target.closest('.pin')) return;
    const u = this.units[(e.target.closest('.page')?.dataset.u || 0) - 1];
    if (!u) return;
    e.preventDefault();
    if (this.tool === 'note') {
      const [x, y] = this.pointOn(u, e);
      noteDialog({ title: 'New Note', value: '', removable: false }).then((text) => {
        if (text?.trim()) this.change(() => this.marks.push({ type: 'note', n: u.n, color: this.color, x, y, text: text.trim() }));
      });
      return;
    }
    const pen = this.tool === 'pen';
    const stroke = { type: 'pen', n: u.n, color: this.color, points: [] };
    const prev = JSON.stringify(this.marks);
    let raf = 0;
    if (pen) this.marks.push(stroke);
    const move = (ev) => {
      for (const c of ev.getCoalescedEvents?.().length ? ev.getCoalescedEvents() : [ev]) {
        const [x, y] = this.pointOn(u, c);
        if (pen) stroke.points.push([+x.toFixed(5), +y.toFixed(5)]);
        else this.eraseAt(u, x, y);
      }
      raf ||= requestAnimationFrame(() => { raf = 0; this.drawMarks(u); });
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      if (pen && stroke.points.length === 1) stroke.points.push(stroke.points[0].map((v) => v + 0.0005));
      if (JSON.stringify(this.marks) !== prev) {
        this.undoStack.push(prev);
        this.redoStack.length = 0;
        this.changed(u.n);
      }
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    move(e);
  }

  eraseAt(u, x, y) {
    const { w, h: hh } = u.size;
    const px = x * w;
    const py = y * hh;
    const hitSeg = ([ax, ay], [bx, by]) => {
      const [x1, y1, x2, y2] = [ax * w, ay * hh, bx * w, by * hh];
      const len = (x2 - x1) ** 2 + (y2 - y1) ** 2 || 1;
      const t = clamp(((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / len, 0, 1);
      return Math.hypot(px - x1 - t * (x2 - x1), py - y1 - t * (y2 - y1)) < 6;
    };
    this.marks = this.marks.filter((m) => {
      if (m.n !== u.n) return true;
      if (m.type === 'note') return Math.hypot(px - m.x * w, py - m.y * hh) > 13;
      if (m.type === 'pen') return !(m.points || []).some((p, i) => i && hitSeg(m.points[i - 1], p));
      return !(m.rects || []).some((r) => px > r.x * w - 2 && px < (r.x + r.w) * w + 2 && py > r.y * hh - 3 && py < (r.y + r.h) * hh + 3);
    });
  }

  async thumb(n, width) {
    const u = this.unit(n);
    const page = await this.doc.getPage(n);
    const rotation = this.rot(u);
    const v = page.getViewport({ scale: 1, rotation });
    const viewport = page.getViewport({ scale: width / v.width, rotation });
    const canvas = h('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await page.render({ canvas, viewport }).promise;
    const g = canvas.getContext('2d');
    const cw = canvas.width;
    const ch = canvas.height;
    for (const m of this.marks) {
      if (m.n !== n) continue;
      if (m.type === 'pen' && m.points?.length > 1) {
        g.save();
        g.strokeStyle = INKS[m.color] || INKS.yellow;
        g.lineWidth = Math.max(1, cw / 240);
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.beginPath();
        m.points.forEach(([px, py], i) => {
          const [vx, vy] = this.toView(px, py, rotation);
          if (i === 0) g.moveTo(vx * cw, vy * ch); else g.lineTo(vx * cw, vy * ch);
        });
        g.stroke();
        g.restore();
      } else if (m.type === 'note') {
        const [vx, vy] = this.toView(m.x, m.y, rotation);
        g.save();
        g.fillStyle = COLORS[m.color] || COLORS.yellow;
        g.fillRect(vx * cw - 4, vy * ch - 4, 8, 8);
        g.restore();
      } else {
        for (const r0 of m.rects || []) {
          const r = this.viewRect(r0, u);
          g.save();
          if (m.type === 'underline') {
            g.fillStyle = INKS[m.color] || INKS.yellow;
            g.fillRect(r.x * cw, (r.y + r.h) * ch - 1.5, r.w * cw, 1.5);
          } else {
            g.globalCompositeOperation = 'multiply';
            g.fillStyle = COLORS[m.color] || COLORS.yellow;
            g.fillRect(r.x * cw, r.y * ch, r.w * cw, r.h * ch);
          }
          g.restore();
        }
      }
    }
    return canvas;
  }

  destroy() {
    this.dead = true;
    this.watch?.disconnect();
    this.resize?.disconnect();
    this.task?.destroy();
  }
}
