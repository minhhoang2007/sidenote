// Viewer for everything that is laid out as a web page rather than fixed PDF pages.
import { Viewer } from './base.js';
import { h, extOf } from './dom.js';
import { native } from './native.js';
import { renderDoc, clean, highlight, hljs } from './markdown.js';

const LANG = {
  py: 'python', pyw: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  c: 'c', h: 'cpp', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', ino: 'cpp', cs: 'csharp', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
  go: 'go', rs: 'rust', rb: 'ruby', php: 'php', r: 'r', jl: 'julia', lua: 'lua', pl: 'perl', scala: 'scala', hs: 'haskell', m: 'matlab',
  v: 'verilog', sv: 'verilog', vh: 'verilog', asm: 'x86asm', s: 'x86asm', sql: 'sql', sh: 'bash', zsh: 'bash', bash: 'bash', css: 'css', scss: 'scss', less: 'less',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', xml: 'xml', svg: 'xml', tex: 'latex', sty: 'latex', cls: 'latex', bib: 'latex',
  diff: 'diff', patch: 'diff', makefile: 'makefile', mk: 'makefile',
};
const isLang = (l) => Boolean(hljs.getLanguage(l));

export class FlowView extends Viewer {
  constructor(kind = 'text') {
    super();
    this.kind = kind;
    this.body = h('div', { class: 'flow' });
    this.el.append(this.body);
    this.size = 1;
  }

  start() {}
  zoomBy(f) {
    const pos = this.position();
    this.size = Math.min(2.4, Math.max(0.6, this.size * f));
    this.body.style.zoom = this.size;
    this.restore(pos);
  }
  zoomLabel() { return `${Math.round(this.size * 100)}%`; }
  setZoom(z) { this.zoomBy((z === 'fit' ? 1 : z) / this.size); }

  add(el, label, text) {
    const n = this.units.length + 1;
    el.classList.add('unit');
    el.dataset.u = n;
    this.units.push({ n, label: label || `part ${n}`, text: text ?? el.innerText ?? el.textContent, el });
    return n;
  }

  // Cut a long document into sections at its headings, so answers can point at them.
  addSections(frag, cls = 'prose') {
    let root = frag;
    while (root.children.length === 1 && /^(DIV|MAIN|ARTICLE|SECTION|BODY)$/.test(root.children[0].tagName)) root = root.children[0];
    const nodes = [...root.childNodes];
    const heads = nodes.filter((n) => /^H[1-3]$/.test(n.nodeName)).length;
    let sec = null;
    let count = 0;
    const flush = () => {
      if (!sec || !sec.textContent.trim() && !sec.querySelector('img,svg,table')) return;
      this.body.append(sec);
      const head = sec.querySelector('h1,h2,h3');
      const title = (head?.querySelector('.katex-html') ? head.textContent.replace(head.querySelector('.katex-mathml')?.textContent || '', '') : head?.textContent)?.trim();
      const n = this.add(sec, title, plainText(sec));
      if (title) this.outline.push({ title, n, depth: Number(head.tagName[1]) - 1 });
    };
    for (const node of nodes) {
      const cut = /^H[1-3]$/.test(node.nodeName) || (heads < 2 && count >= 12);
      if (!sec || (cut && sec.childNodes.length)) { flush(); sec = h('section', { class: cls }); count = 0; }
      sec.append(node);
      if (node.nodeType === 1) count++;
    }
    flush();
  }

  async snip(box) {
    const u = this.unitAt(box);
    if (!u) return null;
    const f = this.fraction(u, box);
    let image = null;
    try { image = await this.picture(box); } catch (e) { console.warn('Snip picture failed, sending text only', e); }
    const text = this.textIn(box);
    if (!image && !text) return null;
    return { n: u.n, label: u.label, rect: f, text, image };
  }

  cover() {
    const b = this.body.getBoundingClientRect();
    const r = this.el.getBoundingClientRect();
    const left = Math.max(b.left, r.left);
    const w = Math.min(b.right, r.right) - left;
    const top = Math.max(b.top, r.top);
    return this.picture(new DOMRect(left, top, w, Math.min(w * 1.3, b.bottom - top, r.bottom - top)));
  }

  textIn(box) {
    const out = [];
    const block = (n) => n.parentElement.closest('p,li,tr,pre,h1,h2,h3,h4,h5,h6,blockquote,.ln,div');
    let last = null;
    for (const u of this.units) {
      const b = u.el.getBoundingClientRect();
      if (b.bottom < box.top || b.top > box.bottom) continue;
      const walk = document.createTreeWalker(u.el, NodeFilter.SHOW_TEXT);
      const seen = new Set();
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!t.data.trim()) continue;
        const math = t.parentElement.closest('.katex');
        if (math) {
          if (seen.has(math)) continue;
          seen.add(math);
          const r = math.getBoundingClientRect();
          if (r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right) out.push(`$${math.querySelector('annotation')?.textContent || math.textContent}$`);
          continue;
        }
        const r = document.createRange();
        r.selectNodeContents(t);
        const rb = r.getBoundingClientRect();
        if (rb.bottom < box.top || rb.top > box.bottom || rb.right < box.left || rb.left > box.right) continue;
        let part = '';
        for (const w of t.data.matchAll(/\S+\s*/g)) {
          r.setStart(t, w.index);
          r.setEnd(t, w.index + w[0].trimEnd().length);
          const q = r.getBoundingClientRect();
          const cy = (q.top + q.bottom) / 2;
          const cx = (q.left + q.right) / 2;
          if (cy > box.top && cy < box.bottom && cx > box.left && cx < box.right) part += w[0];
        }
        if (!part) continue;
        const now = block(t);
        if (last && now !== last) out.push('\n');
        last = now;
        out.push(part);
      }
    }
    return out.join('').trim();
  }

  async picture(box) {
    if (window.webkit?.messageHandlers?.native) return native('snapshot', { x: box.x, y: box.y, w: box.width, h: box.height });
    const { domToCanvas } = await import('modern-screenshot');
    const pairs = [];
    const inside = (el) => { const b = el.getBoundingClientRect(); return b.bottom > box.top - 4 && b.top < box.bottom + 4; };
    const copy = (el) => {
      const tall = el.getBoundingClientRect().height > 1200;
      if (!tall || !el.children.length || /^(svg|CANVAS|IMG)$/i.test(el.tagName) || el.matches('.katex, .katex *')) {
        const c = el.cloneNode(true);
        const from = [el, ...el.querySelectorAll('canvas')].filter((x) => x.tagName === 'CANVAS');
        const to = [c, ...c.querySelectorAll('canvas')].filter((x) => x.tagName === 'CANVAS');
        from.forEach((k, i) => { const im = h('img', { src: k.toDataURL(), style: `${k.style.cssText};width:${k.offsetWidth}px;height:${k.offsetHeight}px` }); if (to[i] === c) c.replaceWith(im); else to[i].replaceWith(im); });
        pairs.push([el, c]);
        return c;
      }
      const c = el.cloneNode(false);
      for (const k of el.childNodes) {
        if (k.nodeType === 1) { if (inside(k) || k.tagName === 'COLGROUP') c.append(copy(k)); } else c.append(k.cloneNode());
      }
      return c;
    };
    const flow = this.body.getBoundingClientRect();
    const wrap = this.body.cloneNode(false);
    for (const k of this.body.children) if (inside(k)) wrap.append(copy(k));
    wrap.querySelectorAll('.snipmark').forEach((e) => e.remove());
    for (const [a, b] of pairs) if (/^(TR|TD|TH)$/.test(a.tagName)) [...a.children].forEach((c, i) => { if (b.children[i]) b.children[i].style.minWidth = `${c.getBoundingClientRect().width / this.size}px`; });
    wrap.style.width = `${flow.width / this.size}px`;
    wrap.style.margin = '0';
    const stage = h('div', { class: 'stage', style: 'position:fixed;left:0;top:0;z-index:-5;pointer-events:none' }, wrap);
    this.el.append(stage);
    try {
      const w0 = wrap.getBoundingClientRect();
      const anchor = pairs.find(([a, b]) => b.isConnected && a.getBoundingClientRect().height);
      if (!anchor) return null;
      const a = anchor[0].getBoundingClientRect();
      const b = anchor[1].getBoundingClientRect();
      const x = b.left - w0.left + (box.left - a.left);
      const y = b.top - w0.top + (box.top - a.top);
      const scale = Math.min(2, 1600 / Math.max(box.width, box.height));
      const fill = getComputedStyle(this.el).getPropertyValue('--paper').trim() || '#fff';
      const full = await domToCanvas(wrap, { scale, backgroundColor: fill, width: w0.width, height: w0.height, timeout: 8000 });
      const out = h('canvas');
      out.width = Math.max(1, Math.round(box.width * scale));
      out.height = Math.max(1, Math.round(box.height * scale));
      const g = out.getContext('2d');
      g.fillStyle = fill;
      g.fillRect(0, 0, out.width, out.height);
      g.drawImage(full, -x * scale, -y * scale);
      return out.toDataURL('image/png');
    } finally { stage.remove(); }
  }
}

function plainText(el) {
  const c = el.cloneNode(true);
  c.querySelectorAll('.katex').forEach((k) => k.replaceWith(`$${k.querySelector('annotation')?.textContent || k.textContent}$`));
  c.querySelectorAll('tr,p,li,h1,h2,h3,h4,pre,br,div').forEach((k) => k.append('\n'));
  c.querySelectorAll('td,th').forEach((k) => k.append('\t'));
  return c.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

// ---- one builder per format ----

export function markdown(text) {
  const v = new FlowView('markdown');
  v.addSections(renderDoc(text));
  return v;
}

export function html(text) {
  const v = new FlowView('html');
  v.addSections(clean(text));
  return v;
}

export function code(text, name) {
  const v = new FlowView('code');
  const ext = extOf(name) || name.toLowerCase();
  const lang = LANG[ext];
  const plain = !lang || !isLang(lang) || text.length > 600000;
  v.body.classList.add(lang ? 'code' : 'plain');
  const lines = splitLines(highlight(text.replace(/\r\n?/g, '\n'), plain ? null : lang));
  const raw = text.replace(/\r\n?/g, '\n').split('\n');
  const step = 60;
  for (let i = 0; i < lines.length; i += step) {
    const sec = h('section', { class: 'lines' });
    sec.innerHTML = lines.slice(i, i + step).map((l, k) => `<div class="ln" data-l="${i + k + 1}">${l || ' '}</div>`).join('');
    v.body.append(sec);
    const end = Math.min(i + step, lines.length);
    v.add(sec, `lines ${i + 1}–${end}`, raw.slice(i, end).join('\n'));
  }
  return v;
}

// highlight.js spans can run over several lines; close and reopen them at each break.
function splitLines(markup) {
  const open = [];
  return markup.split('\n').map((line) => {
    const start = open.join('');
    for (const m of line.matchAll(/<span[^>]*>|<\/span>/g)) { if (m[0] === '</span>') open.pop(); else open.push(m[0]); }
    return start + line + '</span>'.repeat(open.length);
  });
}

export function notebook(text) {
  const nb = JSON.parse(text);
  const v = new FlowView('notebook');
  const lang = nb.metadata?.kernelspec?.language || nb.metadata?.language_info?.name || 'python';
  const join = (x) => (Array.isArray(x) ? x.join('') : x || '');
  const cells = nb.cells || nb.worksheets?.[0]?.cells || [];
  cells.forEach((c, i) => {
    const src = join(c.source ?? c.input);
    const sec = h('section', { class: `cell ${c.cell_type}` });
    let out = '';
    if (c.cell_type === 'markdown') {
      sec.classList.add('prose');
      let md = src;
      for (const [k, a] of Object.entries(c.attachments || {})) for (const [t, d] of Object.entries(a)) md = md.replaceAll(`attachment:${k}`, `data:${t};base64,${join(d).replace(/\n/g, '')}`);
      sec.append(renderDoc(md));
      const head = sec.querySelector('h1,h2,h3');
      if (head) v.outline.push({ title: head.textContent, n: i + 1, depth: Number(head.tagName[1]) - 1 });
    } else {
      const pre = h('pre', { class: 'src' });
      pre.innerHTML = c.cell_type === 'code' ? highlight(src, lang) : highlight(src);
      sec.append(pre);
      for (const o of c.outputs || []) {
        const d = o.data || o;
        const img = ['image/png', 'image/jpeg'].find((t) => d[t]);
        if (img) sec.append(h('img', { src: `data:${img};base64,${join(d[img]).replace(/\n/g, '')}`, alt: 'Cell output' }));
        else if (d['text/html']) { const box = h('div', { class: 'out prose' }); box.append(clean(join(d['text/html']))); sec.append(box); } else {
          const t = (join(o.text) || join(d['text/plain']) || join(o.traceback && [].concat(o.traceback).join('\n'))).replace(/\x1b\[[0-9;]*m/g, '');
          if (t) sec.append(h('pre', { class: `out ${o.output_type === 'error' ? 'err' : ''}` }, t));
        }
        out += join(o.text) || join(d['text/plain']) || '';
      }
    }
    v.body.append(sec);
    v.add(sec, `cell ${i + 1}`, src + (out ? `\n\nOutput:\n${out.slice(0, 3000)}` : ''));
  });
  return v;
}

export function image(blob, name) {
  const v = new FlowView('image');
  const sec = h('section', { class: 'picture' }, h('img', { src: URL.createObjectURL(blob), alt: name }));
  v.body.append(sec);
  v.add(sec, 'image', '');
  v.scanned = true;
  v.pageImage = async () => {
    const im = sec.firstChild;
    await im.decode();
    const k = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight));
    const c = h('canvas');
    c.width = im.naturalWidth * k || 1000;
    c.height = im.naturalHeight * k || 1000;
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.88);
  };
  return v;
}

export async function sheet(buf, name) {
  // Spreadsheets are parsed in a worker so a bad file cannot touch the page.
  const w = new Worker('/sheet.js');
  const sheets = await new Promise((resolve, reject) => {
    w.onmessage = (e) => (e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.sheets));
    w.onerror = () => reject(new Error('This spreadsheet could not be read.'));
    w.postMessage({ buf, name }, [buf]);
  }).finally(() => w.terminate());
  const v = new FlowView('sheet');
  for (const s of sheets) {
    const table = h('table', {});
    if (sheets.length > 1) v.body.append(h('h2', { class: 'sheetname' }, s.name));
    v.body.append(table);
    const letters = (i) => (i >= 26 ? letters(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
    table.append(h('thead', {}, h('tr', {}, h('th'), Array.from({ length: s.cols }, (_, i) => h('th', {}, letters(i))))));
    for (let i = 0; i < s.rows.length || i === 0; i += 80) {
      const rows = s.rows.slice(i, i + 80);
      const tb = h('tbody', {}, rows.map((r, k) => h('tr', {}, h('th', {}, String(i + k + 1)), Array.from({ length: s.cols }, (_, c) => h('td', { class: /^-?[\d.,\s%$€£]+$/.test(r[c] || '') ? 'num' : '' }, r[c] || '')))));
      table.append(tb);
      const n = v.add(tb, `${sheets.length > 1 ? `${s.name}, ` : ''}rows ${i + 1}–${i + Math.max(rows.length, 1)}`, rows.map((r) => r.join('\t')).join('\n'));
      if (i === 0) v.outline.push({ title: s.name, n, depth: 0 });
    }
    if (s.more) v.body.append(h('p', { class: 'cutnote' }, `Showing the first ${s.rows.length} of ${s.total} rows.`));
  }
  return v;
}

export async function epub(buf) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buf);
  const xml = async (p) => new DOMParser().parseFromString(await zip.file(p).async('string'), 'application/xml');
  const opfPath = (await xml('META-INF/container.xml')).querySelector('rootfile').getAttribute('full-path');
  const opf = await xml(opfPath);
  const resolve = (base, rel) => decodeURIComponent(new URL(rel, `http://x/${base}`).pathname.slice(1));
  const items = new Map([...opf.getElementsByTagNameNS('*', 'item')].map((i) => [i.getAttribute('id'), i]));
  const v = new FlowView('book');
  const byPath = new Map();
  for (const ref of opf.getElementsByTagNameNS('*', 'itemref')) {
    const it = items.get(ref.getAttribute('idref'));
    if (!it) continue;
    const p = resolve(opfPath, it.getAttribute('href'));
    const src = await zip.file(p)?.async('string');
    if (!src) continue;
    const doc = new DOMParser().parseFromString(src, 'application/xhtml+xml');
    const bodyEl = doc.querySelector('parsererror') ? new DOMParser().parseFromString(src, 'text/html').body : doc.querySelector('body');
    for (const im of bodyEl.querySelectorAll('img, image')) {
      const attr = im.hasAttribute('src') ? 'src' : im.hasAttribute('href') ? 'href' : 'xlink:href';
      const f = im.getAttribute(attr) && zip.file(resolve(p, im.getAttribute(attr)));
      if (!f) continue;
      const type = /\.svg$/i.test(f.name) ? 'image/svg+xml' : /\.png$/i.test(f.name) ? 'image/png' : 'image/jpeg';
      im.setAttribute(attr, `data:${type};base64,${await f.async('base64')}`);
    }
    const sec = h('section', { class: 'prose chapter' });
    sec.append(clean(bodyEl.innerHTML));
    if (!sec.textContent.trim() && !sec.querySelector('img,svg')) continue;
    for (const a of sec.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^[a-z]+:/i.test(href)) continue;
      const target = href.startsWith('#') ? p : resolve(p, href.split('#')[0]);
      a.removeAttribute('target');
      a.onclick = (e) => { e.preventDefault(); const n = byPath.get(target); if (n) v.goto(n); };
    }
    v.body.append(sec);
    const head = sec.querySelector('h1,h2,h3')?.textContent.trim().replace(/\s+/g, ' ');
    const n = v.add(sec, head || `section ${v.units.length + 1}`, plainText(sec));
    byPath.set(p, n);
    if (head) v.outline.push({ title: head, n, depth: 0 });
  }
  return v;
}

export async function docx(buf) {
  const { renderAsync } = await import('docx-preview');
  const v = new FlowView('word');
  const styles = h('div');
  const inner = h('div', { class: 'docpages' });
  v.body.append(styles, inner);
  await renderAsync(buf, inner, styles, { className: 'docx', inWrapper: false, renderAltChunks: false, useBase64URL: true });
  v.laidOut = () => {
    for (const s of inner.querySelectorAll(':scope > section')) v.add(s, `p. ${v.units.length + 1}`, plainText(s));
    if (!v.units.length) v.add(inner, 'document', plainText(inner));
    for (const e of inner.querySelectorAll('p[class*="heading" i], p[class*="Title"]')) {
      const d = Number(/heading(\d)/i.exec(e.className)?.[1] || 1) - 1;
      if (e.textContent.trim() && d < 3) v.outline.push({ title: e.textContent.trim(), n: Number(e.closest('.unit').dataset.u), depth: d });
    }
  };
  v.laidOut();
  return v;
}

export async function pptx(buf) {
  const { init } = await import('pptx-preview');
  const v = new FlowView('slides');
  const host = h('div', { class: 'slides' });
  v.body.append(host);
  await init(host, { width: 960, height: 540, mode: 'list' }).preview(buf);
  for (const s of host.querySelectorAll('.pptx-preview-slide-wrapper')) {
    const text = plainText(s);
    const n = v.add(s, `slide ${v.units.length + 1}`, text);
    v.outline.push({ title: text.split('\n').find((l) => l.trim())?.trim().slice(0, 70) || `Slide ${n}`, n, depth: 0 });
  }
  return v;
}
