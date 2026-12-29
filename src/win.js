import { h, icon, iconButton, call, toast, dialog, debounce, clamp, extOf } from './dom.js';
import { app, saveSettings, loadModels, currentModel } from './state.js';
import { pickModel, EFFORT_NAME } from './picker.js';
import { openViewer as openFlowViewer } from './open.js';
import { PdfView, COLORS } from './pdfview.js';
import { Chat } from './chat.js';

const SVG = {
  sidebar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><rect width="18" height="18" x="3" y="3" rx="2.5"/><path d="M9 3v18"/><path d="M5.5 7h1.5M5.5 10h1.5M5.5 13h1.5"/></svg>',
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="lucide chev"><path d="m6 9 6 6 6-6"/></svg>',
  zoomout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><circle cx="11" cy="11" r="7.5"/><path d="m20.5 20.5-4-4"/><path d="M8 11h6"/></svg>',
  zoom1: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><circle cx="11" cy="11" r="7.5"/><path d="m20.5 20.5-4-4"/><path d="M10 8.5 11.4 7.7v6.6"/><path d="M9.8 14.3h3.2"/></svg>',
  zoomin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><circle cx="11" cy="11" r="7.5"/><path d="m20.5 20.5-4-4"/><path d="M11 8v6M8 11h6"/></svg>',
  highlight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>',
  underline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="M6 4v6a6 6 0 0 0 12 0V4"/><line x1="4" x2="20" y1="20" y2="20"/></svg>',
  snip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="M4 8V6a2 2 0 0 1 2-2h2"/><path d="M4 16v2a2 2 0 0 0 2 2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v2"/><path d="M16 20h2a2 2 0 0 0 2-2v-2"/></svg>',
  rotate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
  markup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><circle cx="12" cy="12" r="9"/><path d="m8.5 18 2-6.5a1.5 1.5 0 0 1 3 0l2 6.5"/><path d="M9.7 14.5h4.6"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" x2="12" y1="2" y2="15"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="lucide"><circle cx="11" cy="11" r="7.5"/><path d="m20 20-3.8-3.8"/></svg>',
  ibeam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="M9 4h6M9 20h6M12 4v16M10 12h4"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="M3 17c3.3-3.3 5-5 7-3s-1 6 2 6 5-5 9-9"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><rect width="16" height="16" x="4" y="4" rx="2.5"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>',
  erase: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg>',
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="m15 18-6-6 6-6"/></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide"><path d="m9 18 6-6-6-6"/></svg>',
};

const sym = (name) => {
  const t = document.createElement('template');
  t.innerHTML = SVG[name];
  const s = t.content.firstChild;
  s.setAttribute('aria-hidden', 'true');
  return s;
};

const symBtn = (name, label, onclick, extra = {}) =>
  h('button', { type: 'button', title: label, 'aria-label': label, onclick, ...extra, class: `ib ${extra.class || ''}`.trim() }, sym(name));

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const isLibraryWindow = params.has('library');

let ipcSeq = 1;
const ipcPending = new Map();
window.__ipcReply = (id, value, err) => {
  const p = ipcPending.get(id);
  if (!p) return;
  ipcPending.delete(id);
  if (err) p.reject(new Error(err)); else p.resolve(value);
};

function winIpc(type, payload = {}) {
  if (!window.ipc) return Promise.resolve(null);
  const id = ipcSeq++;
  return new Promise((resolve, reject) => {
    ipcPending.set(id, { resolve, reject });
    window.ipc.postMessage(JSON.stringify({ id, type, ...payload }));
  });
}

function uint8ToB64(bytes) {
  let out = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) out += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(out);
}
function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const darkMedia = matchMedia('(prefers-color-scheme: dark)');
const syncTheme = () => {
  const d = darkMedia.matches;
  document.documentElement.dataset.theme = d ? 'dark' : 'light';
  if (window.ipc) winIpc('theme', { dark: d }).catch(() => {});
};
darkMedia.addEventListener('change', syncTheme);
syncTheme();

function popupMenu(anchorOrPoint, items) {
  document.querySelector('.menu')?.remove();
  document.querySelector('.infopop')?.remove();
  const close = () => {
    m.remove();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('keydown', key, true);
  };
  const outside = (e) => {
    if (m.contains(e.target)) return;
    if (anchorOrPoint instanceof Element && anchorOrPoint.contains(e.target)) return;
    close();
  };
  const key = (e) => {
    if (e.key === 'Escape') { close(); if (anchorOrPoint instanceof Element) anchorOrPoint.focus(); e.stopPropagation(); return; }
    const all = [...m.querySelectorAll('button:not(:disabled)')];
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && all.length) { e.preventDefault(); all[(all.indexOf(document.activeElement) + step + all.length) % all.length]?.focus(); }
  };
  const m = h('div', { class: 'menu', role: 'menu' }, items.map((it) => {
    if (it === '-') return h('hr');
    return h('button', {
      type: 'button', role: 'menuitem', disabled: Boolean(it.disabled),
      onclick: () => { close(); it.run(); },
    },
    it.check !== undefined && h('span', { class: 'chk' }, it.check ? '✓' : ''),
    it.dot && h('i', { class: 'dotc', style: `--c:${it.dot}` }),
    it.sym && sym(it.sym),
    h('span', { class: 'ml' }, it.label),
    it.side && h('small', {}, it.side));
  }));
  document.body.append(m);
  const a = anchorOrPoint instanceof Element
    ? anchorOrPoint.getBoundingClientRect()
    : { left: anchorOrPoint.x, right: anchorOrPoint.x, top: anchorOrPoint.y, bottom: anchorOrPoint.y };
  m.style.left = `${Math.max(8, Math.min(a.left, innerWidth - m.offsetWidth - 8))}px`;
  const below = innerHeight - a.bottom - 12;
  if (below < Math.min(m.offsetHeight, 240) && a.top > below) {
    m.style.maxHeight = `${a.top - 12}px`;
    m.style.top = `${Math.max(8, a.top - 6 - Math.min(m.offsetHeight, a.top - 12))}px`;
  } else {
    m.style.top = `${a.bottom + 5}px`;
    m.style.maxHeight = `${Math.max(120, below)}px`;
  }
  addEventListener('pointerdown', outside, true);
  addEventListener('keydown', key, true);
  m.querySelector('button:not(:disabled)')?.focus();
  return close;
}

const PPT_LIKE = new Set(['pptx', 'ppt', 'pps', 'ppsx', 'pptm', 'odp', 'odt', 'doc']);

async function openAnyViewer(doc, onStatus) {
  const ext = extOf(doc.name);
  const res = await fetch(`/api/docs/${doc.id}/file`);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'The file could not be read.');
  const buf = await res.arrayBuffer();
  const head = new TextDecoder('latin1').decode(buf.slice(0, 1024));
  const openPdf = async (ab) => {
    const v = new PdfView();
    await v.load(ab);
    if (!v.units.length) throw new Error('This PDF has no pages.');
    return v;
  };
  if (head.includes('%PDF-')) return openPdf(buf);
  if (PPT_LIKE.has(ext)) {
    onStatus?.(`Converting ${doc.name}`);
    try {
      const conv = await fetch(`/api/docs/${doc.id}/converted`);
      if (conv.ok && (conv.headers.get('content-type') || '').includes('pdf')) {
        return openPdf(await conv.arrayBuffer());
      }
    } catch {}
  }
  return openFlowViewer(doc);
}

const tabs = [];
let active = null;
let inlineLibrary = false;
let libFilter = '';
let libDocs = [];
let markupOpen = false;
let endSnip = null;
let thumbObserver = null;

const ACCEPT = '.pdf,.md,.markdown,.txt,.docx,.doc,.rtf,.odt,.pptx,.ppt,.odp,.xlsx,.xls,.ods,.csv,.tsv,.epub,.ipynb,.html,.tex,.png,.jpg,.jpeg,.webp,.gif,.svg,.heic,text/*,*';
const chooser = h('input', {
  type: 'file', multiple: true, accept: ACCEPT, hidden: true,
  onchange: async () => {
    const list = [...chooser.files];
    chooser.value = '';
    for (const f of list) {
      try {
        const meta = await call(`docs?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
        if (meta) await openTab(meta);
      } catch (e) { toast(e.message); }
    }
  },
});
document.body.append(chooser);

async function chooseFiles() {
  if (window.ipc) {
    try {
      const list = await winIpc('openPanel');
      if (Array.isArray(list)) for (const meta of list) await openTab(meta);
    } catch (e) { toast(e.message); }
    return;
  }
  chooser.click();
}

async function openFromLibrary(id) {
  if (isLibraryWindow && window.ipc) {
    await winIpc('openDocInReader', { id });
    return;
  }
  if (window.ipc) {
    try {
      const meta = await winIpc('openStoredOrDisk', { id });
      if (meta) { inlineLibrary = false; await openTab(meta); return; }
    } catch (e) { toast(e.message); return; }
  }
  const doc = await call(`docs/${id}`);
  inlineLibrary = false;
  await openTab(doc);
}

function showTabBar() {
  $('tabrow').hidden = isLibraryWindow || inlineLibrary || tabs.length < 2;
}

function rememberTabs() {
  if (isLibraryWindow) return;
  saveSettings({ winTabs: tabs.map((t) => ({ id: t.id, name: t.name })), winActive: active?.id || null });
}

async function openTab(meta, show = true) {
  let tab = tabs.find((t) => t.id === meta.id);
  if (!tab) {
    tab = { id: meta.id, name: meta.name };
    tab.btn = h('div', {
      class: 'tab', role: 'tab', tabIndex: 0, title: meta.name,
      onclick: () => activate(tab),
      onkeydown: (e) => { if (e.key === 'Enter') activate(tab); },
      onauxclick: (e) => { if (e.button === 1) closeTab(tab); },
    },
    iconButton('x', `Close ${meta.name}`, (e) => { e.stopPropagation(); closeTab(tab); }),
    h('span', {}, meta.name),
    h('i', { class: 'dot' }));
    tab.pane = h('div', { class: 'pane', hidden: true }, h('div', { class: 'loading' }, 'Opening'));
    tabs.push(tab);
    $('tabs').append(tab.btn);
    $('reader').append(tab.pane);
    showTabBar();
    rememberTabs();
  } else if (meta.hash && tab.doc && tab.doc.hash !== meta.hash) {
    tab.viewer?.destroy();
    tab.viewer = null;
    tab.failed = false;
    tab.loading = null;
  }
  if (show) {
    inlineLibrary = false;
    await activate(tab);
  }
  return tab;
}

async function loadTab(tab) {
  const setStatus = (msg) => tab.pane.replaceChildren(h('div', { class: 'loading' }, msg));
  setStatus('Opening');
  tab.doc = await call(`docs/${tab.id}`);
  tab.name = tab.doc.name;
  tab.btn.querySelector('span').textContent = tab.name;
  const v = tab.viewer = await openAnyViewer(tab.doc, setStatus);
  if (!v.units.length) throw new Error('There is nothing to show in this file.');
  tab.pane.replaceChildren(v.el);
  if (v.kind === 'pdf') {
    v.marks = tab.doc.marks || [];
    v.onmarks = (marks, pageN) => {
      call(`docs/${tab.id}/marks`, { method: 'PUT', json: marks }).catch((e) => toast(e.message));
      if (tab === active) { refreshThumb(pageN); renderToolbar(); }
    };
    v.onrotate = (pageN) => {
      if (tab === active) refreshThumb(pageN, true);
    };
    v.setTool('select');
  }
  v.start();
  v.restore(tab.doc.view || {});
  const keepView = debounce(() => call(`docs/${tab.id}/view`, { method: 'PUT', json: v.position() }).catch(() => {}), 600);
  v.onmove = () => { if (tab === active) { updatePlace(); keepView(); } };
  v.onoutline = () => {
    if (tab !== active) return;
    if (v.kind !== 'pdf' && v.outline.length && !app.settings.hideSide) {
      app.settings.sideMode = 'contents';
    }
    renderSidebar();
  };
  v.onsnipmark = (s) => { setChat(true); tab.chat.reveal(s.message); };
  tab.onbusy = (b) => tab.btn.classList.toggle('busy', b);
  tab.chat = new Chat(tab);
  if (v.kind !== 'pdf' && v.outline.length && !app.settings.hideSide) {
    app.settings.sideMode = 'contents';
  }
  if (tab.doc.thumb !== tab.doc.hash) {
    setTimeout(async () => {
      try {
        const url = tab.viewer && !tab.pane.hidden && await v.cover();
        if (!url) return;
        const im = h('img', { src: url });
        await im.decode();
        const w = Math.min(440, im.naturalWidth || 440);
        const c = h('canvas');
        c.width = w;
        c.height = Math.max(1, Math.round(w * (im.naturalHeight || 560) / Math.max(1, im.naturalWidth || 440)));
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(im, 0, 0, c.width, c.height);
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
        if (blob) await call(`docs/${tab.id}/thumb`, { method: 'PUT', body: blob });
      } catch {}
    }, 800);
  }
}

async function activate(tab) {
  active = tab;
  endSnip?.();
  closeFind();
  document.querySelector('.infopop')?.remove();
  showTabBar();
  for (const t of tabs) {
    t.btn.classList.toggle('on', t === tab);
    t.btn.setAttribute('aria-selected', String(t === tab));
    t.pane.hidden = t !== tab;
  }
  $('home').hidden = !inlineLibrary;
  $('work').hidden = inlineLibrary;
  $('welcome').hidden = Boolean(tab) || inlineLibrary;
  const title = inlineLibrary ? 'Library' : tab ? tab.name : 'Sidenote';
  document.title = title;
  if (window.ipc) winIpc('setTitle', { title }).catch(() => {});
  rememberTabs();
  if (inlineLibrary) {
    renderToolbar();
    await loadLibrary();
    return;
  }
  if (!tab) {
    $('chatslot').replaceChildren();
    renderToolbar();
    renderSidebar();
    drawWelcome();
    return;
  }
  tab.btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('chatslot').replaceChildren(...(tab.chat ? [tab.chat.el] : []));
  if (!tab.viewer && !tab.failed) {
    tab.loading ||= loadTab(tab).catch((e) => {
      tab.failed = true;
      tab.viewer?.destroy();
      tab.viewer = null;
      tab.pane.replaceChildren(h('div', { class: 'failed' }, h('h2', {}, 'This file did not open'), h('p', {}, e.message)));
    });
    renderToolbar();
    renderSidebar();
    await tab.loading;
    if (tab !== active) return;
    if (tab.chat) $('chatslot').replaceChildren(tab.chat.el);
  }
  if (tab.chat) {
    tab.chat.modelSlot.append(app.modelButton);
    tab.chat.refresh();
    tab.chat.down();
  }
  renderToolbar();
  renderSidebar();
}

function closeTab(tab = active) {
  if (!tab) {
    if (window.ipc) winIpc('closeWindow').catch(() => {});
    return;
  }
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tabs.splice(i, 1);
  tab.viewer?.destroy();
  tab.chat?.destroy();
  tab.btn.remove();
  tab.pane.remove();
  showTabBar();
  if (tab === active) activate(tabs[i] || tabs[i - 1] || null);
  else rememberTabs();
}

function drawWelcome() {
  $('welcome').replaceChildren(
    h('h2', {}, 'Open a document'),
    h('p', {}, 'PDF, Office documents, spreadsheets, EPUB, Markdown, notebooks, images, and code.'),
    h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'btn main', onclick: chooseFiles }, 'Open…'),
      h('button', { type: 'button', class: 'btn', onclick: showLibrary }, 'Library')));
}

const ago = (t) => {
  const d = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  return d <= 0 ? `Today, ${new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : d === 1 ? 'Yesterday' : d < 7 ? `${d} days ago` : new Date(t).toLocaleDateString();
};

function drawLibrary() {
  if (!libDocs.length) {
    $('home').replaceChildren(h('div', { class: 'empty' },
      h('h1', {}, 'Nothing here yet'),
      h('p', {}, 'Files you open in Sidenote show up here with their chats.'),
      h('button', { type: 'button', class: 'btn main', onclick: async () => {
        if (isLibraryWindow && window.ipc) { await winIpc('openPanelInReader'); loadLibrary(); }
        else await chooseFiles();
      } }, 'Open files')));
    return;
  }
  const list = libDocs.filter((d) => d.name.toLowerCase().includes(libFilter.toLowerCase()));
  $('home').replaceChildren(list.length ? h('div', { class: 'grid' }, list.map((d) => h('div', { class: 'card' },
    h('button', { type: 'button', class: 'cover', onclick: () => openFromLibrary(d.id), title: d.path || d.name },
      h('span', { class: 'art' }, d.thumb ? h('img', { src: `/api/docs/${d.id}/thumb?${d.thumb.slice(0, 8)}`, alt: '', loading: 'lazy' }) : h('span', { class: 'plainart' }, extOf(d.name) || 'file')),
      h('span', { class: 'nm' }, d.name),
      h('small', {}, d.messages ? `${Math.ceil(d.messages / 2)} question${d.messages > 2 ? 's' : ''}` : ago(d.opened))),
    iconButton('x', `Remove ${d.name}`, async () => {
      const ok = await dialog({ title: `Remove ${d.name}?`, text: 'Its chat and annotations go with it. The original file is not touched.', choices: [{ label: 'Remove', value: true, danger: true }] });
      if (!ok) return;
      try {
        await call(`docs/${d.id}`, { method: 'DELETE' });
        const open = tabs.find((k) => k.id === d.id);
        if (open) closeTab(open);
        await loadLibrary();
      } catch (e) { toast(e.message); }
    })))) : h('p', { class: 'none' }, 'No file has that name.'));
}

async function loadLibrary() {
  try { libDocs = await call('docs'); } catch (e) { toast(e.message); }
  drawLibrary();
}

function showLibrary() {
  if (window.ipc) {
    winIpc('openLibrary').catch((e) => toast(e.message));
    return;
  }
  inlineLibrary = true;
  activate(active);
}

let subEl = null;
const findInput = h('input', {
  type: 'search', placeholder: 'Search', 'aria-label': 'Search',
  oninput: debounce(() => runSearch(), 200),
  onkeydown: (e) => {
    if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  },
});
const findLabel = h('span', { class: 'flabel' });

$('findbar').append(
  findLabel,
  h('div', { class: 'seg' }, symBtn('left', 'Previous', () => findStep(-1)), h('i', { class: 'cut' }), symBtn('right', 'Next', () => findStep(1))),
  h('button', { type: 'button', class: 'btn', onclick: () => closeFind() }, 'Done'));

async function runSearch() {
  const q = findInput.value.trim();
  const v = active?.viewer;
  $('findbar').hidden = !q || !v;
  if (!v) return;
  if (!q) { v.clearFind(); findLabel.textContent = ''; return; }
  v.find(q);
  await v.showHit(0);
  updateFindLabel();
}
function updateFindLabel() {
  const v = active?.viewer;
  const c = v?.hits?.length || 0;
  findLabel.textContent = c === 0 ? 'Not found' : `${v.hit + 1} of ${c}`;
}
async function findStep(d) {
  const v = active?.viewer;
  if (!v || !findInput.value.trim()) return;
  await v.showHit(d);
  updateFindLabel();
}
function openFind() {
  if (!active?.viewer) return;
  findInput.focus();
  findInput.select();
}
function closeFind() {
  $('findbar').hidden = true;
  findInput.value = '';
  findInput.blur();
  for (const t of tabs) t.viewer?.clearFind();
}

function setTool(t) {
  const v = active?.viewer;
  if (v?.kind !== 'pdf') return;
  if ((t === 'highlight' || t === 'underline') && v.markSelection(t)) {
    renderToolbar();
    return;
  }
  v.setTool(t);
  if (['pen', 'note', 'erase'].includes(t)) markupOpen = true;
  renderToolbar();
}

function toggleMarkup() {
  const v = active?.viewer;
  if (v?.kind !== 'pdf') return;
  markupOpen = !markupOpen;
  if (!markupOpen) v.setTool('select');
  renderToolbar();
}

function showSide(mode, remember = true) {
  if (remember) {
    saveSettings({ hideSide: mode === null, ...(mode ? { sideMode: mode } : {}) });
  } else {
    app.settings.hideSide = mode === null;
    if (mode) app.settings.sideMode = mode;
  }
  renderSidebar();
  renderToolbar();
}

function setChat(on) {
  document.body.classList.toggle('nochat', !on);
  saveSettings({ hideChat: !on });
  renderToolbar();
}

function inkMenu(anchor, withUnderline) {
  const v = active?.viewer;
  if (v?.kind !== 'pdf') return;
  popupMenu(anchor, [
    ...Object.entries(COLORS).map(([name, hex]) => ({
      label: name[0].toUpperCase() + name.slice(1),
      dot: hex,
      check: v.color === name,
      run: () => { v.color = name; if (withUnderline) setTool('highlight'); else renderToolbar(); },
    })),
    ...(withUnderline ? ['-', { label: 'Underline', sym: 'underline', check: v.tool === 'underline', run: () => setTool('underline') }] : []),
  ]);
}

function showInfoPopover(anchor) {
  const existing = document.querySelector('.infopop');
  if (existing) { existing.remove(); return; }
  document.querySelector('.menu')?.remove();
  if (!active?.doc) return;
  const rows = [['Name', active.name]];
  if (active.doc.path) {
    const dir = active.doc.path.replace(/[\\/][^\\/]+$/, '');
    if (dir && dir !== active.doc.path) rows.push(['Where', dir]);
  }
  const v = active.viewer;
  if (v?.kind === 'pdf') {
    rows.push(['Pages', String(v.units.length)]);
    if (v.metaInfo?.title) rows.push(['Title', v.metaInfo.title]);
    if (v.metaInfo?.author) rows.push(['Author', v.metaInfo.author]);
    if (v.metaInfo?.creator) rows.push(['Created with', v.metaInfo.creator]);
    const mm = v.pageSizeMm();
    if (mm) rows.push(['Page size', mm]);
  }
  const pop = h('dl', { class: 'infopop', role: 'dialog', 'aria-label': 'Document info' },
    rows.flatMap(([k, val]) => [h('dt', {}, k), h('dd', {}, val)]));
  document.body.append(pop);
  const a = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(a.left + a.width / 2 - pop.offsetWidth / 2, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${a.bottom + 6}px`;
  const close = (e) => {
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    if (e.type === 'pointerdown' && (pop.contains(e.target) || anchor.contains(e.target))) return;
    pop.remove();
    removeEventListener('pointerdown', close, true);
    removeEventListener('keydown', close, true);
  };
  addEventListener('pointerdown', close, true);
  addEventListener('keydown', close, true);
}

function showShareMenu(anchor) {
  if (!active?.doc) return;
  const pdf = active.viewer?.kind === 'pdf';
  const items = [];
  if (active.doc.path && window.ipc) {
    items.push({ label: 'Show in File Explorer', run: () => winIpc('revealInExplorer', { path: active.doc.path }).catch((e) => toast(e.message)) });
  }
  if (pdf) items.push({ label: 'Export Annotated PDF…', run: () => exportAnnotated() });
  items.push({ label: 'Export Chat as Markdown…', run: () => exportChat() });
  popupMenu(anchor, items);
}

function renderToolbar() {
  const bar = $('toolbar');
  if (isLibraryWindow || inlineLibrary) {
    $('markup').hidden = true;
    $('findbar').hidden = true;
    const libSearch = h('input', {
      type: 'search', placeholder: 'Search', 'aria-label': 'Search Library', value: libFilter,
      oninput: (e) => { libFilter = e.target.value; drawLibrary(); },
    });
    bar.replaceChildren(
      !isLibraryWindow && tabs.length > 0 && h('div', { class: 'caps' }, h('button', { type: 'button', class: 'ib wide', title: 'Back to Reader', onclick: () => { inlineLibrary = false; activate(active); } }, sym('left'))),
      h('div', { class: 'title' }, h('b', {}, 'Library')),
      h('span', { class: 'gap' }),
      h('label', { class: 'caps search' }, sym('search'), libSearch));
    return;
  }

  const v = active?.viewer;
  const hasDoc = Boolean(active && v);
  const pdf = v?.kind === 'pdf';
  const chatShown = !document.body.classList.contains('nochat');
  const sideShown = !$('side').hidden;
  const sideMode = pdf && (app.settings.sideMode !== 'contents' || !v?.outline.length) ? 'pages' : 'contents';

  const sideBtn = h('button', {
    type: 'button', class: 'ib wide', title: 'Sidebar', 'aria-label': 'View',
    onclick: () => popupMenu(sideBtn, [
      { label: 'Hide Sidebar', check: !sideShown, disabled: !hasDoc, run: () => showSide(null) },
      { label: 'Thumbnails', check: sideShown && sideMode === 'pages', disabled: !pdf, run: () => showSide('pages') },
      { label: 'Table of Contents', check: sideShown && sideMode === 'contents', disabled: !v?.outline?.length, run: () => showSide('contents') },
      '-',
      { label: 'Library', run: showLibrary },
    ]),
  }, sym('sidebar'), sym('chev'));

  subEl = h('button', { type: 'button', class: 'sub', title: 'Go to Page…', onclick: () => goToPage() });

  const hlActive = pdf && v.tool === 'highlight';
  const hlBtn = symBtn('highlight', 'Highlight', () => setTool(hlActive ? 'select' : 'highlight'), {
    disabled: !pdf,
    class: hlActive ? 'inkon' : '',
    style: hlActive ? `--on:${COLORS[v.color]}` : '',
  });
  const hlDrop = h('button', { type: 'button', class: 'ib slim', title: 'Highlight color', disabled: !pdf, onclick: () => inkMenu(hlDrop, true) }, sym('chev'));

  const infoBtn = symBtn('info', 'About this file', () => showInfoPopover(infoBtn), { disabled: !hasDoc });
  const shareBtn = symBtn('share', 'Share', () => showShareMenu(shareBtn), { disabled: !hasDoc });

  bar.replaceChildren(
    h('div', { class: 'caps' }, sideBtn),
    active && h('div', { class: 'title' }, h('b', { title: active.name }, active.name), subEl),
    h('span', { class: 'gap' }),
    h('div', { class: 'caps' },
      symBtn('zoomout', 'Zoom Out', () => zoomOut(), { disabled: !hasDoc }),
      symBtn('zoom1', 'Actual Size', () => actualSize(), { disabled: !hasDoc }),
      symBtn('zoomin', 'Zoom In', () => zoomIn(), { disabled: !hasDoc })),
    h('div', { class: 'caps' }, hlBtn, h('i', { class: 'cut' }), hlDrop),
    h('div', { class: 'caps' },
      symBtn('snip', 'Snip an area to ask about', () => startSnip(), { disabled: !hasDoc }),
      symBtn('rotate', 'Rotate this page', () => rotateLeft(), { disabled: !pdf }),
      symBtn('markup', 'Show or hide drawing tools', () => toggleMarkup(), { disabled: !pdf, class: pdf && markupOpen ? 'on' : '' }),
      infoBtn,
      shareBtn,
      symBtn('chat', 'Show or hide the chat', () => setChat(!chatShown), { disabled: !hasDoc, class: hasDoc && chatShown ? 'on' : '' })),
    h('label', { class: 'caps search' }, sym('search'), Object.assign(findInput, { disabled: !hasDoc })));

  $('markup').hidden = !(pdf && markupOpen);
  if (pdf && markupOpen) {
    const tools = [
      ['select', 'ibeam', 'Select Text'],
      ['pen', 'pen', 'Draw'],
      ['underline', 'underline', 'Underline'],
      ['note', 'note', 'Note'],
      ['erase', 'erase', 'Erase'],
    ];
    const inkBtn = h('button', { type: 'button', class: 'ib wide', title: 'Color', onclick: () => inkMenu(inkBtn, false) },
      h('i', { class: 'dotc', style: `--c:${COLORS[v.color]}` }), sym('chev'));
    $('markup').replaceChildren(
      ...tools.map(([tool, ic, tip]) => symBtn(ic, tip, () => setTool(tool), { class: v.tool === tool ? 'on' : '' })),
      h('i', { class: 'cut' }),
      inkBtn);
  }
  updatePlace();
}

function updatePlace() {
  const v = active?.viewer;
  if (!v || !subEl) return;
  const n = v.current();
  const total = v.units.length;
  subEl.textContent = v.kind === 'pdf' ? `Page ${n} of ${total}` : total > 1 ? `Part ${n} of ${total}` : '';
  subEl.hidden = !subEl.textContent;
  const items = [...$('side').querySelectorAll('[data-n]')];
  const cur = items.filter((e) => Number(e.dataset.n) <= n).pop();
  if (cur && !cur.classList.contains('on')) cur.scrollIntoView({ block: 'nearest' });
  items.forEach((e) => e.classList.toggle('on', e === cur));
}

function renderSidebar() {
  const v = active?.viewer;
  const side = $('side');
  const sg = $('sidegrip');
  thumbObserver?.disconnect();
  const canShow = v && !app.settings.hideSide && (v.kind === 'pdf' || v.outline.length > 0);
  side.hidden = !canShow;
  sg.hidden = !canShow;
  if (!canShow) return;
  const mode = v.kind !== 'pdf' ? 'contents' : (app.settings.sideMode === 'contents' && v.outline.length ? 'contents' : 'pages');
  const body = h('div', { class: `sidebody ${mode}` });
  if (mode === 'pages') {
    thumbObserver = new IntersectionObserver((entries) => entries.forEach(async (e) => {
      if (!e.isIntersecting || e.target.rendered) return;
      e.target.rendered = true;
      const n = Number(e.target.dataset.n);
      const c = await v.thumb(n, 320).catch(() => null);
      if (c && e.target.isConnected) e.target.querySelector('i,canvas')?.replaceWith(c);
    }), { root: body, rootMargin: '320px' });
    for (const u of v.units) {
      const flip = v.rot(u) % 180 !== 0;
      const b = h('button', { type: 'button', 'data-n': u.n, class: 'thumb', onclick: () => v.goto(u.n) },
        h('i', { style: `aspect-ratio:${flip ? u.size.h / u.size.w : u.size.w / u.size.h}` }),
        h('span', {}, String(u.n)));
      body.append(b);
      thumbObserver.observe(b);
    }
  } else {
    body.append(...v.outline.map((o) => h('button', {
      type: 'button', 'data-n': o.n, style: `padding-left:${8 + o.depth * 12}px`, onclick: () => v.goto(o.n),
    }, o.title)));
  }
  side.replaceChildren(body);
  updatePlace();
  body.querySelector('.on')?.scrollIntoView({ block: 'center' });
}

async function refreshThumb(n, resized = false) {
  const v = active?.viewer;
  if (v?.kind !== 'pdf' || $('side').hidden) return;
  const el = $('side').querySelector(`.thumb[data-n="${n}"]`);
  if (!el) return;
  if (resized) {
    const u = v.unit(n);
    const flip = v.rot(u) % 180 !== 0;
    const ph = el.querySelector('i');
    if (ph) ph.style.aspectRatio = `${flip ? u.size.h / u.size.w : u.size.w / u.size.h}`;
  }
  const c = await v.thumb(n, 320).catch(() => null);
  if (c && el.isConnected) {
    el.rendered = true;
    el.querySelector('i,canvas')?.replaceWith(c);
  }
}

function selectionSnip() {
  const sel = getSelection();
  const v = active?.viewer;
  if (!v || !sel.rangeCount || sel.isCollapsed || !v.el.contains(sel.anchorNode)) return null;
  const text = sel.toString().trim();
  if (!text) return null;
  const box = sel.getRangeAt(0).getBoundingClientRect();
  const u = v.unitAt(box);
  if (!u) return null;
  const b = u.el.getBoundingClientRect();
  const cut = new DOMRect(
    Math.max(box.left, b.left),
    Math.max(box.top, b.top),
    Math.max(1, Math.min(box.right, b.right) - Math.max(box.left, b.left)),
    Math.max(1, Math.min(box.bottom, b.bottom) - Math.max(box.top, b.top)));
  return { n: u.n, label: u.label, rect: v.storeRect(v.fraction(u, cut), u), text, image: null };
}

function askSelection(explain = false) {
  const s = selectionSnip();
  if (!s) { toast('Select some text first.'); return; }
  getSelection().removeAllRanges();
  setChat(true);
  active.chat.attach(s);
  if (explain) active.chat.send('Explain this.');
  else active.chat.input.focus();
}

document.addEventListener('pointerup', () => setTimeout(() => {
  const v = active?.viewer;
  if (v?.kind === 'pdf' && (v.tool === 'highlight' || v.tool === 'underline')) {
    v.markSelection(v.tool);
  }
}, 0));

document.addEventListener('contextmenu', (e) => {
  const v = active?.viewer;
  if (!v || !v.el.contains(e.target)) return;
  const s = selectionSnip();
  if (!s) return;
  e.preventDefault();
  popupMenu({ x: e.clientX, y: e.clientY }, [
    { label: 'Ask About Selection', run: () => askSelection(false) },
    { label: 'Explain Selection', run: () => askSelection(true) },
    ...(v.kind === 'pdf' ? [{ label: 'Highlight Selection', run: () => v.markSelection('highlight') }] : []),
    '-',
    { label: 'Copy', run: () => { navigator.clipboard.writeText(s.text); getSelection().removeAllRanges(); } },
  ]);
});

function startSnip() {
  const tab = active;
  if (!tab?.viewer || endSnip) return;
  if (selectionSnip()) { askSelection(false); return; }
  getSelection().removeAllRanges();
  const host = $('mid');
  const cut = h('div', { class: 'snipcut', hidden: true });
  const layer = h('div', { class: 'sniplayer' }, cut);
  host.append(layer);
  let from = null;
  let box = null;
  layer.onpointerdown = (e) => {
    if (e.button !== 0) return;
    from = [e.clientX, e.clientY];
    layer.setPointerCapture(e.pointerId);
    layer.classList.add('drag');
  };
  layer.onpointermove = (e) => {
    if (!from) return;
    const r = host.getBoundingClientRect();
    const x = clamp(e.clientX, r.left, r.right);
    const y = clamp(e.clientY, r.top, r.bottom);
    box = new DOMRect(Math.min(from[0], x), Math.min(from[1], y), Math.abs(x - from[0]), Math.abs(y - from[1]));
    cut.hidden = false;
    cut.style.cssText = `left:${box.x - r.left}px;top:${box.y - r.top}px;width:${box.width}px;height:${box.height}px`;
  };
  layer.onwheel = (e) => { if (!from) tab.viewer.el.scrollTop += e.deltaY; };
  layer.onpointerup = async () => {
    from = null;
    if (!box || box.width <= 8 || box.height <= 8) {
      box = null;
      cut.hidden = true;
      layer.classList.remove('drag');
      return;
    }
    const picked = box;
    endSnip?.();
    try {
      const s = await tab.viewer.snip(picked);
      if (s) { setChat(true); tab.chat.attach(s); tab.chat.input.focus(); }
      else toast('There is nothing in that area.');
    } catch (e) { toast(e.message); }
  };
  endSnip = () => { layer.remove(); endSnip = null; };
}

function zoomIn() { const v = active?.viewer; if (!v) return; v.zoomBy(1.15); updatePlace(); }
function zoomOut() { const v = active?.viewer; if (!v) return; v.zoomBy(1 / 1.15); updatePlace(); }
function actualSize() { const v = active?.viewer; if (!v) return; v.setZoom(v.kind === 'pdf' ? 96 / 72 : 'fit'); updatePlace(); }
function zoomToFit() { const v = active?.viewer; if (!v) return; v.setZoom('fit'); updatePlace(); }
function rotateLeft() { const v = active?.viewer; if (v?.kind === 'pdf') v.rotate(-90); }
function rotateRight() { const v = active?.viewer; if (v?.kind === 'pdf') v.rotate(90); }

async function goToPage() {
  const v = active?.viewer;
  if (!v) return;
  const val = await dialog({
    title: `Go to ${v.kind === 'pdf' ? 'page' : 'part'}:`,
    input: { placeholder: `1 to ${v.units.length}`, value: String(v.current()) },
    choices: [{ label: 'Go' }],
  });
  const n = parseInt(val, 10);
  if (n) v.goto(n);
}

async function saveOutput(bytes, name, ext, openAfter = false) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (window.ipc) {
    const meta = await winIpc('saveFile', { name, ext, data: uint8ToB64(u8), openAfter });
    if (openAfter && meta) await openTab(meta);
    return;
  }
  const blob = new Blob([u8], { type: ext === 'pdf' ? 'application/pdf' : 'text/markdown;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
  if (openAfter && ext === 'pdf') {
    const file = new File([u8], name, { type: 'application/pdf' });
    const meta = await call(`docs?name=${encodeURIComponent(name)}`, { method: 'POST', body: file });
    if (meta) await openTab(meta);
  }
}

async function currentPdfBytes(ed) {
  const v = active.viewer;
  const raw = await v.doc.getData();
  const hasRot = Object.keys(v.rots || {}).length > 0;
  return v.marks.length || hasRot ? ed.annotated(raw, v.marks, v.rots) : raw;
}

async function exportAnnotated() {
  if (active?.viewer?.kind !== 'pdf') return;
  try {
    const ed = await import('./pdfedit.js');
    const out = await currentPdfBytes(ed);
    const stem = active.name.replace(/\.[^.]+$/, '');
    await saveOutput(out, `${stem} annotated.pdf`, 'pdf', false);
  } catch (e) { toast(e.message); }
}

async function extractPages() {
  const v = active?.viewer;
  if (v?.kind !== 'pdf') return;
  try {
    const ed = await import('./pdfedit.js');
    const text = await dialog({
      title: 'Copy pages to a new PDF',
      text: `This file has ${v.units.length} pages. Separate ranges with commas, such as 1-3, 8.`,
      input: { value: String(v.current()), placeholder: '1-3, 8' },
      choices: [{ label: 'Create PDF' }],
    });
    if (text === null) return;
    const indexes = ed.parsePages(text, v.units.length);
    const src = await currentPdfBytes(ed);
    const out = await ed.extract(src, indexes);
    const stem = active.name.replace(/\.[^.]+$/, '');
    await saveOutput(out, `${stem} pages.pdf`, 'pdf', true);
  } catch (e) { toast(e.message); }
}

async function mergeFiles() {
  const v = active?.viewer;
  if (v?.kind !== 'pdf') return;
  try {
    const ed = await import('./pdfedit.js');
    let extra = [];
    if (window.ipc) {
      const list = await winIpc('pickMergePdfs');
      if (!Array.isArray(list) || !list.length) return;
      extra = list.map((b) => b64ToUint8(b));
    } else {
      const files = await new Promise((resolve) => {
        const i = h('input', { type: 'file', multiple: true, accept: '.pdf', onchange: () => resolve([...i.files]), oncancel: () => resolve([]) });
        i.click();
      });
      if (!files.length) return;
      extra = await Promise.all(files.map((f) => f.arrayBuffer()));
    }
    const src = await currentPdfBytes(ed);
    const out = await ed.merge([src, ...extra]);
    const stem = active.name.replace(/\.[^.]+$/, '');
    await saveOutput(out, `${stem} merged.pdf`, 'pdf', true);
  } catch (e) { toast(e.message); }
}

async function exportChat() {
  if (!active?.chat) return;
  try {
    const stem = active.name.replace(/\.[^.]+$/, '');
    const bytes = new TextEncoder().encode(active.chat.asMarkdown());
    await saveOutput(bytes, `${stem} notes.md`, 'md', false);
  } catch (e) { toast(e.message); }
}

async function printDoc() {
  if (!active?.viewer) return;
  if (active.viewer.kind === 'pdf') {
    try {
      const ed = await import('./pdfedit.js');
      const out = await currentPdfBytes(ed);
      document.querySelector('iframe.printer')?.remove();
      const url = URL.createObjectURL(new Blob([out], { type: 'application/pdf' }));
      const f = h('iframe', { class: 'printer', src: url });
      f.onload = () => setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch { window.print(); } }, 350);
      document.body.append(f);
    } catch (e) { toast(e.message); }
    return;
  }
  if (window.ipc) winIpc('print').catch(() => window.print());
  else window.print();
}

function cycleTab(step) {
  if (tabs.length < 2) return;
  const idx = tabs.indexOf(active);
  activate(tabs[(idx + step + tabs.length) % tabs.length]);
}

const grip = $('grip');
const setChatWidth = (w) => {
  const clamped = Math.round(clamp(w, 290, Math.min(760, innerWidth * 0.62)));
  app.settings.chatWidth = clamped;
  document.body.style.setProperty('--chat', `${clamped}px`);
};
grip.onpointerdown = (e) => {
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  grip.onpointermove = (ev) => setChatWidth(innerWidth - ev.clientX);
  grip.onpointerup = () => { grip.onpointermove = null; saveSettings({ chatWidth: app.settings.chatWidth }); };
};
grip.onkeydown = (e) => {
  const d = { ArrowLeft: 24, ArrowRight: -24 }[e.key];
  if (d) { setChatWidth($('panel').offsetWidth + d); saveSettings({ chatWidth: app.settings.chatWidth }); }
};

const sideGrip = $('sidegrip');
const setSideWidth = (w) => {
  const clamped = Math.round(clamp(w, 140, 320));
  app.settings.sideWidth = clamped;
  document.body.style.setProperty('--side-w', `${clamped}px`);
};
sideGrip.onpointerdown = (e) => {
  e.preventDefault();
  sideGrip.setPointerCapture(e.pointerId);
  sideGrip.onpointermove = (ev) => setSideWidth(ev.clientX);
  sideGrip.onpointerup = () => { sideGrip.onpointermove = null; saveSettings({ sideWidth: app.settings.sideWidth }); };
};
sideGrip.onkeydown = (e) => {
  const d = { ArrowRight: 20, ArrowLeft: -20 }[e.key];
  if (d) { setSideWidth($('side').offsetWidth + d); saveSettings({ sideWidth: app.settings.sideWidth }); }
};

const modelBtn = app.modelButton = h('button', { type: 'button', id: 'model', title: 'Choose a model', onclick: pickModel });
app.onmodel = () => {
  const m = currentModel();
  modelBtn.replaceChildren(...[h('span', {}, m ? m.base || m.name : 'Choose a model'), m?.effort && h('small', {}, EFFORT_NAME[m.effort]), icon('down')].filter(Boolean));
  active?.chat?.refresh();
};

$('addtab').append(icon('plus'));
$('addtab').onclick = chooseFiles;

let dragDepth = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('drop'); } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('drop'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('drop');
  if (window.ipc) return;
  for (const f of [...(e.dataTransfer?.files || [])]) {
    try {
      const meta = await call(`docs?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      if (meta) await openTab(meta);
    } catch (err) { toast(err.message); }
  }
});

addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const alt = e.altKey;
  const shift = e.shiftKey;
  const k = e.key.toLowerCase();
  const typing = e.target.closest?.('input,textarea,dialog,.menu,.picker');

  if (e.key === 'Escape') {
    if (endSnip) { e.preventDefault(); endSnip(); return; }
    if (!$('findbar').hidden || e.target === findInput) { e.preventDefault(); closeFind(); return; }
    if (!typing && active?.viewer?.kind === 'pdf') setTool('select');
    return;
  }
  if (e.key === 'F11') { e.preventDefault(); winIpc('fullscreen').catch(() => {}); return; }
  if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); cycleTab(shift ? -1 : 1); return; }

  if (mod && alt) {
    if (e.code === 'Digit1') { e.preventDefault(); showSide(null); return; }
    if (e.code === 'Digit2') { e.preventDefault(); showSide('pages'); return; }
    if (e.code === 'Digit3') { e.preventDefault(); showSide('contents'); return; }
    if (k === 'c') { e.preventDefault(); setChat(document.body.classList.contains('nochat')); return; }
    if (k === 'g') { e.preventDefault(); goToPage(); return; }
    if (k === 'a') { e.preventDefault(); toggleMarkup(); return; }
    if (k === 'h') { e.preventDefault(); setTool('highlight'); return; }
    if (k === 'u') { e.preventDefault(); setTool('underline'); return; }
    if (k === 'd') { e.preventDefault(); setTool('pen'); return; }
    if (k === 'n') { e.preventDefault(); setTool('note'); return; }
    if (k === 'e') { e.preventDefault(); setTool('erase'); return; }
  }

  if (mod && shift) {
    if (k === 'l') { e.preventDefault(); showLibrary(); return; }
    if (k === 'e') { e.preventDefault(); exportAnnotated(); return; }
    if (k === 'a') { e.preventDefault(); askSelection(false); return; }
    if (k === 'x') { e.preventDefault(); askSelection(true); return; }
    if (k === 'g') { e.preventDefault(); findStep(-1); return; }
    if (k === 'z' && !typing) { e.preventDefault(); active?.viewer?.redo?.(); return; }
  }

  if (mod && !shift && !alt) {
    if (k === 'o') { e.preventDefault(); chooseFiles(); return; }
    if (k === 'w') { e.preventDefault(); closeTab(active); return; }
    if (k === 'p') { e.preventDefault(); printDoc(); return; }
    if (k === 'f') { e.preventDefault(); openFind(); return; }
    if (k === 'g') { e.preventDefault(); findStep(1); return; }
    if (k === 'k') { e.preventDefault(); startSnip(); return; }
    if (k === '0') { e.preventDefault(); actualSize(); return; }
    if (k === '9') { e.preventDefault(); zoomToFit(); return; }
    if (k === '=' || k === '+') { e.preventDefault(); zoomIn(); return; }
    if (k === '-') { e.preventDefault(); zoomOut(); return; }
    if (k === 'l' && !typing) { e.preventDefault(); rotateLeft(); return; }
    if (k === 'r' && !typing) { e.preventDefault(); rotateRight(); return; }
    if (k === 'z' && !typing) { e.preventDefault(); active?.viewer?.undo?.(); return; }
    if (k === 'y' && !typing) { e.preventDefault(); active?.viewer?.redo?.(); return; }
    if (k === 'q') { e.preventDefault(); winIpc('quit').catch(() => {}); return; }
  }
});

window.winApp = {
  open: chooseFiles,
  library: showLibrary,
  closeTab: () => closeTab(active),
  exportAnnotated,
  extractPages,
  mergeFiles,
  exportChat,
  print: printDoc,
  undo: () => active?.viewer?.undo?.(),
  redo: () => active?.viewer?.redo?.(),
  askSelection: () => askSelection(false),
  explainSelection: () => askSelection(true),
  find: openFind,
  findNext: () => findStep(1),
  findPrev: () => findStep(-1),
  hideSidebar: () => showSide(null),
  showThumbnails: () => showSide('pages'),
  showContents: () => showSide('contents'),
  toggleChat: () => setChat(document.body.classList.contains('nochat')),
  actualSize,
  zoomToFit,
  zoomIn,
  zoomOut,
  toggleMarkup,
  goToPage,
  snip: startSnip,
  summarize: () => { if (active?.chat) { setChat(true); active.chat.scan(); } },
  tool: setTool,
  rotateLeft,
  rotateRight,
  clearChat: () => { if (active?.chat) { setChat(true); active.chat.clear(); } },
  nextTab: () => cycleTab(1),
  prevTab: () => cycleTab(-1),
  async openDocs(list) {
    if (!Array.isArray(list)) return;
    document.body.classList.remove('drop');
    dragDepth = 0;
    for (const meta of list) await openTab(meta, true);
  },
  setDrop(on) {
    document.body.classList.toggle('drop', Boolean(on));
  },
  refreshLibrary: loadLibrary,
};

app.settings = await call('settings').catch((e) => { toast(e.message); return {}; });
if (app.settings.chatWidth) setChatWidth(app.settings.chatWidth);
if (app.settings.sideWidth) setSideWidth(app.settings.sideWidth);
if (app.settings.hideChat) document.body.classList.add('nochat');
app.onmodel();

if (isLibraryWindow) {
  $('home').hidden = false;
  $('work').hidden = true;
  renderToolbar();
  await loadLibrary();
  addEventListener('focus', loadLibrary);
  if (window.ipc) winIpc('ready', { library: true }).catch(() => {});
} else {
  $('work').hidden = false;
  loadModels().then(() => {
    if (currentModel() || app.settings.model) return;
    const first = app.groups.find((g) => g.models.length);
    if (first) { saveSettings({ model: `${first.id}:${first.models[0].id}` }); app.onmodel(); }
  }).catch((e) => toast(e.message));
  addEventListener('focus', async () => {
    const s = await call('settings').catch(() => null);
    if (s?.model) { app.settings.model = s.model; app.onmodel(); }
  });

  let bootDocs = [];
  if (window.ipc) {
    bootDocs = (await winIpc('ready', { library: false }).catch(() => null)) || [];
  }
  if (bootDocs.length) {
    for (let i = 0; i < bootDocs.length; i++) await openTab(bootDocs[i], i === bootDocs.length - 1);
  } else {
    const { winTabs: saved = [], winActive: lastActive } = app.settings;
    const allDocs = saved.length ? await call('docs').catch(() => []) : [];
    for (const t of saved) if (allDocs.some((d) => d.id === t.id)) await openTab(t, false);
    if (tabs.length) {
      await activate(tabs.find((t) => t.id === lastActive) || tabs[0]);
    } else {
      await activate(null);
      if (window.ipc) chooseFiles();
    }
  }
}
