// One page, three uses inside the app window: the chat beside a PDF, a whole non-PDF document with its chat, and the library.
import { h, iconButton, icon, call, toast, dialog, debounce, extOf } from './dom.js';
import { app, saveSettings, loadModels, currentModel } from './state.js';
import { pickModel } from './picker.js';
import { native } from './native.js';
import { openViewer } from './open.js';
import { Chat } from './chat.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
let tab = null;

const dark = matchMedia('(prefers-color-scheme: dark)');
const look = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
dark.addEventListener('change', look);
look();

// Stands in for a viewer when PDFKit is showing the pages.
class PdfPages {
  constructor() {
    this.units = [];
    this.snips = [];
    this.page = 1;
    this.textReady = this.load();
  }
  async load() {
    const { pages, current, scanned } = await native('pages');
    this.units = pages.map((text, i) => ({ n: i + 1, label: `p. ${i + 1}`, text }));
    this.page = current;
    this.scanned = scanned;
  }
  current() { return this.page; }
  unit(n) { return this.units[n - 1]; }
  goto(n, rect) { native('goto', { n, rect: rect || null }); }
  setSnips(snips) { this.snips = snips; native('snips', { list: snips.filter((s) => s.rect).map((s) => ({ n: s.n, rect: s.rect, message: s.message })) }); }
  pageImage(n) { return native('pageImage', { n }); }
}

// ---------- called from Swift ----------

window.shell = {
  page(n) { if (tab) tab.viewer.page = n; },
  attach(s) { tab?.chat.attach(s); },
  explain(s) { tab?.chat.attach(s); tab?.chat.send('Explain this.'); },
  summarize() { tab?.chat.scan(); },
  clear() { tab?.chat.clear(); },
  exportChat() { native('save', { name: `${tab.name.replace(/\.[^.]+$/, '')} notes.md`, text: tab.chat.asMarkdown() }); },
  focusChat() { tab?.chat.input.focus(); },
  // The rest is for documents shown in this page.
  zoom(z) { const v = tab?.viewer; if (!v) return; if (z === 'in') v.zoomBy(1.15); else if (z === 'out') v.zoomBy(1 / 1.15); else v.setZoom('fit'); place(); },
  goto(n) { tab?.viewer.goto(n); },
  async snip(x, y, w, h) {
    try { const s = await tab.viewer.snip(new DOMRect(x, y, w, h)); if (s) tab.chat.attach(s); else toast('There is nothing in that area.'); } catch (e) { toast(e.message); }
  },
  askSelection(explain) { const s = selection(); if (!s) { toast('Select some text first.'); return; } getSelection().removeAllRanges(); this[explain ? 'explain' : 'attach'](s); },
  async find(q) { const v = tab?.viewer; if (!v?.find) return; if (!q) v.clearFind(); else { v.find(q); await v.showHit(); } found(); },
  async findStep(d) { await tab?.viewer.showHit?.(d); found(); },
  toggleChat() { document.body.classList.toggle('nochat'); },
  filter(q) { filter = q; drawHome(); },
};
const found = () => { const v = tab.viewer; native('found', { count: v.hits?.length || 0, at: v.hits?.length ? v.hit + 1 : 0 }); };

function selection() {
  const sel = getSelection();
  const v = tab?.viewer;
  if (!sel.rangeCount || sel.isCollapsed || !v?.el?.contains(sel.anchorNode)) return null;
  const text = sel.toString().trim();
  const box = sel.getRangeAt(0).getBoundingClientRect();
  const u = text && v.unitAt(box);
  return u ? { n: u.n, label: u.label, rect: v.fraction(u, box), text, image: null } : null;
}

function place() {
  const v = tab.viewer;
  const n = v.current();
  native('place', { n, total: v.units.length, label: v.unit(n)?.label || '' });
}

// ---------- a document ----------

async function start(id, pdf) {
  $('work').hidden = false;
  document.body.classList.toggle('chatonly', pdf);
  const doc = await call(`docs/${id}`);
  tab = { id, name: doc.name, doc, onbusy: (busy) => native('busy', { busy }) };
  if (pdf) {
    tab.viewer = new PdfPages();
    await tab.viewer.textReady;
  } else {
    $('mid').replaceChildren(h('div', { class: 'loading' }, 'Opening'));
    let v;
    try {
      v = await openViewer(doc);
      if (!v.units.length) throw new Error('There is nothing to show in this file.');
    } catch (e) {
      document.body.classList.add('nochat');
      $('mid').replaceChildren(h('div', { class: 'failed' }, h('h2', {}, 'This file did not open'), h('p', {}, e.message)));
      return;
    }
    tab.viewer = v;
    $('mid').replaceChildren(v.el);
    v.restore(doc.view);
    const keep = debounce(() => call(`docs/${id}/view`, { method: 'PUT', json: v.position() }).catch(() => {}), 600);
    v.onmove = () => { place(); keep(); };
    v.onsnipmark = (s) => { document.body.classList.remove('nochat'); tab.chat.reveal(s.message); };
    native('outline', { items: v.outline });
    place();
    if (doc.thumb !== doc.hash) {
      setTimeout(async () => {
        try { const url = await v.cover(); if (url) native('cover', { url }); } catch (e) { console.warn(e); }
      }, 900);
    }
  }
  tab.chat = new Chat(tab);
  window.shell.reveal = (m) => tab.chat.reveal(m);
  $('chatslot').replaceChildren(tab.chat.el);
  tab.chat.modelSlot.append(app.modelButton);
  tab.chat.refresh();
  tab.chat.down();
}

const modelBtn = app.modelButton = h('button', { type: 'button', id: 'model', title: 'Choose a model', onclick: pickModel });
app.onmodel = () => {
  const m = currentModel();
  modelBtn.replaceChildren(...[h('span', {}, m ? m.base || m.name : 'Choose a model'), m?.effort && h('small', {}, { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Max' }[m.effort]), icon('down')].filter(Boolean));
  tab?.chat?.refresh();
};

const grip = $('grip');
const widen = (w) => { app.settings.chatWidth = Math.round(Math.max(300, Math.min(w, innerWidth * 0.6))); document.body.style.setProperty('--chat', `${app.settings.chatWidth}px`); };
grip.onpointerdown = (e) => {
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  grip.onpointermove = (ev) => widen(innerWidth - ev.clientX);
  grip.onpointerup = () => { grip.onpointermove = null; saveSettings({ chatWidth: app.settings.chatWidth }); };
};
grip.onkeydown = (e) => { const d = { ArrowLeft: 24, ArrowRight: -24 }[e.key]; if (d) { widen($('panel').offsetWidth + d); saveSettings({ chatWidth: app.settings.chatWidth }); } };

// ---------- library ----------

let filter = '';
let docs = [];
const ago = (t) => {
  const d = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  return d <= 0 ? `Today, ${new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : d === 1 ? 'Yesterday' : d < 7 ? `${d} days ago` : new Date(t).toLocaleDateString();
};

function drawHome() {
  if (!docs.length) {
    $('home').replaceChildren(h('div', { class: 'empty' }, h('h1', {}, 'Nothing here yet'), h('p', {}, 'Files you open in Sidenote show up here with their chats.'),
      h('button', { type: 'button', class: 'btn main', onclick: () => native('openPanel') }, 'Open files')));
    return;
  }
  const list = docs.filter((d) => d.name.toLowerCase().includes(filter.toLowerCase()));
  $('home').replaceChildren(list.length ? h('div', { class: 'grid' }, list.map((d) => h('div', { class: 'card' },
    h('button', { type: 'button', class: 'cover', onclick: () => native('openDoc', { id: d.id }), title: d.path || d.name },
      h('span', { class: 'art' }, d.thumb ? h('img', { src: `/api/docs/${d.id}/thumb?${d.thumb.slice(0, 8)}`, alt: '', loading: 'lazy' }) : h('span', { class: 'plainart' }, extOf(d.name) || 'file')),
      h('span', { class: 'nm' }, d.name),
      h('small', {}, d.messages ? `${Math.ceil(d.messages / 2)} question${d.messages > 2 ? 's' : ''}` : ago(d.opened))),
    iconButton('x', `Remove ${d.name}`, async () => {
      const ok = await dialog({ title: `Remove ${d.name}?`, text: 'Its chat and annotations go with it. The original file is not touched.', choices: [{ label: 'Remove', value: true, danger: true }] });
      if (!ok) return;
      try { await call(`docs/${d.id}`, { method: 'DELETE' }); home(); } catch (e) { toast(e.message); }
    })))) : h('p', { class: 'none' }, 'No file has that name.'));
}
async function home() {
  $('home').hidden = false;
  try { docs = await call('docs'); } catch (e) { toast(e.message); }
  drawHome();
}

// ---------- start ----------

app.settings = await call('settings').catch((e) => { toast(e.message); return {}; });
if (app.settings.chatWidth) widen(app.settings.chatWidth);
app.onmodel();
if (params.has('doc')) {
  await start(params.get('doc'), params.has('pdf')).catch((e) => toast(e.message));
  loadModels().then(() => {
    if (currentModel() || app.settings.model) return;
    const first = app.groups.find((g) => g.models.length);
    if (first) { saveSettings({ model: `${first.id}:${first.models[0].id}` }); app.onmodel(); }
  }).catch((e) => toast(e.message));
  // Another tab may have switched the model.
  addEventListener('focus', async () => { const s = await call('settings').catch(() => null); if (s?.model) { app.settings.model = s.model; app.onmodel(); } });
} else {
  await home();
  addEventListener('focus', home);
}
native('ready');
