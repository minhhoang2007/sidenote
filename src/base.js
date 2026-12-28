// Shared by every viewer: position tracking, jumping, snip marks and find.
import { h, clamp } from './dom.js';

export class Viewer {
  constructor() {
    this.units = [];      // [{ n, label, text, el }]
    this.outline = [];    // [{ title, n, depth }]
    this.el = h('div', { class: 'scroller', tabIndex: 0 });
    this.snips = [];
    this.textReady = Promise.resolve();
    this.el.addEventListener('scroll', () => {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => { this.raf = 0; this.onmove?.(); });
    });
  }

  unit(n) { return this.units[n - 1]; }

  current() {
    const top = this.el.getBoundingClientRect().top;
    // At the very top the first part counts, further down the one a third of the way into view.
    const line = top + 14 + Math.min(this.el.scrollTop, this.el.clientHeight * 0.35);
    let lo = 0;
    let hi = this.units.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.units[mid].el.getBoundingClientRect().top <= line) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  }

  goto(n, rect, flash = true) {
    const u = this.unit(clamp(n, 1, this.units.length));
    if (!u) return;
    const b = u.el.getBoundingClientRect();
    const top = this.el.getBoundingClientRect().top;
    const y = rect ? b.height * this.viewRect(rect, u).y - this.el.clientHeight * 0.25 : -12;
    this.el.scrollTop += b.top - top + y;
    if (flash && !rect) {
      u.el.classList.remove('flash');
      void u.el.offsetWidth;
      u.el.classList.add('flash');
      setTimeout(() => u.el.classList.remove('flash'), 1300);
    }
  }

  position() {
    const n = this.current();
    const el = this.unit(n)?.el;
    if (!el) return {};
    const b = el.getBoundingClientRect();
    return { n, y: (this.el.getBoundingClientRect().top - b.top) / (b.height || 1) };
  }

  restore({ n, y } = {}) {
    const el = n && this.unit(n)?.el;
    if (!el) return;
    const b = el.getBoundingClientRect();
    this.el.scrollTop += b.top - this.el.getBoundingClientRect().top + (y || 0) * b.height;
  }

  // Stored rectangles are fractions of their unit. PDF pages override these to handle rotation.
  viewRect(r) { return r; }
  storeRect(r) { return r; }

  unitAt(box) {
    let best = null;
    let area = 0;
    for (const u of this.units) {
      const b = u.el.getBoundingClientRect();
      const a = Math.max(0, Math.min(b.bottom, box.bottom) - Math.max(b.top, box.top))
        * Math.max(0, Math.min(b.right, box.right) - Math.max(b.left, box.left));
      if (a > area) { area = a; best = u; }
    }
    return best;
  }

  fraction(u, box) {
    const b = u.el.getBoundingClientRect();
    return { x: (box.left - b.left) / b.width, y: (box.top - b.top) / b.height, w: box.width / b.width, h: box.height / b.height };
  }

  setSnips(snips) {
    this.snips = snips;
    for (const u of this.units) this.drawSnips(u);
  }

  drawSnips(u) {
    u.el.querySelectorAll(':scope > .snipmark').forEach((e) => e.remove());
    for (const s of this.snips) {
      if (s.n !== u.n || !s.rect) continue;
      const r = this.viewRect(s.rect, u);
      u.el.append(h('button', {
        class: 'snipmark', type: 'button', title: 'Go to this question', 'aria-label': 'Go to this question',
        style: `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`,
        onclick: () => this.onsnipmark?.(s),
      }, h('i')));
    }
  }

  // ---- find ----

  find(query) {
    const q = query.toLowerCase();
    this.query = q;
    this.hits = [];
    if (q) {
      for (const u of this.units) {
        const t = (u.text || '').toLowerCase();
        for (let i = t.indexOf(q), k = 0; i >= 0 && this.hits.length < 5000; i = t.indexOf(q, i + q.length), k++) this.hits.push({ n: u.n, k });
      }
    }
    const cur = this.units.length ? this.current() : 1;
    this.hit = Math.max(0, this.hits.findIndex((x) => x.n >= cur));
    this.paintFind();
    return this.hits.length;
  }

  async showHit(step = 0) {
    if (!this.hits?.length) return;
    this.hit = (this.hit + step + this.hits.length) % this.hits.length;
    const { n } = this.hits[this.hit];
    if (n !== this.current()) this.goto(n, null, false);
    await this.ready?.(n);
    this.paintFind();
    const r = this.activeRange?.getBoundingClientRect();
    const box = this.el.getBoundingClientRect();
    if (r && r.height && (r.top < box.top + 40 || r.bottom > box.bottom - 40)) this.el.scrollTop += r.top - box.top - box.height * 0.35;
  }

  // The text can be split over many nodes, so match against the joined text and map back.
  ranges(el, q) {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let all = '';
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      if (t.parentElement.closest('.snipmark,.pin,.katex-mathml,style')) continue;
      nodes.push([all.length, t]);
      all += t.data;
    }
    const flat = all.toLowerCase();
    if (flat.length !== all.length) return [];
    const locate = (p) => {
      let lo = 0;
      let hi = nodes.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (nodes[m][0] <= p) lo = m; else hi = m - 1; }
      return [nodes[lo][1], p - nodes[lo][0]];
    };
    const out = [];
    for (let i = flat.indexOf(q); i >= 0; i = flat.indexOf(q, i + q.length)) {
      const r = document.createRange();
      r.setStart(...locate(i));
      const [en, eo] = locate(i + q.length - 1);
      r.setEnd(en, eo + 1);
      out.push(r);
    }
    return out;
  }

  textEl(u) { return u.el; }

  paintFind() {
    if (!CSS.highlights) return;
    CSS.highlights.delete('find');
    CSS.highlights.delete('find-now');
    this.activeRange = null;
    if (!this.query || !this.hits?.length) return;
    const now = this.hits[this.hit];
    const all = [];
    for (const u of this.units) {
      if (Math.abs(u.n - now.n) > 4) continue;
      const el = this.textEl(u);
      if (!el) continue;
      const rs = this.ranges(el, this.query);
      if (u.n === now.n && rs.length) this.activeRange = rs[Math.min(now.k, rs.length - 1)];
      all.push(...rs);
    }
    CSS.highlights.set('find', new Highlight(...all.filter((r) => r !== this.activeRange)));
    if (this.activeRange) CSS.highlights.set('find-now', new Highlight(this.activeRange));
  }

  clearFind() { this.query = ''; this.hits = []; this.paintFind(); }
  destroy() {}
}
