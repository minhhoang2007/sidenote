// The model picker: one tab per provider, a list of models, and an effort switch where a model has one.
import { h, icon, toast } from './dom.js';
import { app, saveSettings, loadModels, addresses } from './state.js';

const TABS = [
  { name: 'Claude', groups: ['claude'] },
  { name: 'Gemini', groups: ['gemini'] },
  { name: 'Antigravity', groups: ['antigravity'] },
  { name: 'Local', groups: ['ollama', 'lmstudio'] },
];
const ABOUT = {
  'claude:sonnet': 'Good for most questions', 'claude:opus': 'Deeper reasoning', 'claude:haiku': 'Quick answers', 'claude:fable': 'For the hardest questions',
  'gemini:auto': 'Chooses a model for you', 'gemini:pro': 'Deeper reasoning', 'gemini:flash': 'Quick answers', 'gemini:flash-lite': 'Lightest and quickest',
};
const EFFORT = ['low', 'medium', 'high', 'xhigh'];
const EFFORT_NAME = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Max' };

export const providerOf = (ref = '') => TABS.findIndex((t) => t.groups.includes(ref.split(':')[0]));

export function pickModel() {
  const open = document.querySelector('.picker');
  if (open) { open.close(); return null; }
  const anchor = app.modelButton;
  let tab = Math.max(0, providerOf(app.settings.model));

  const seg = h('div', { class: 'ptabs', role: 'tablist' });
  const list = h('div', { class: 'plist', role: 'listbox', 'aria-label': 'Models' });
  const foot = h('div', { class: 'pfoot' });
  const box = h('div', { class: 'picker', role: 'dialog', 'aria-label': 'Choose a model' }, seg, list, foot);

  const choose = (ref) => { saveSettings({ model: ref }); app.onmodel(); };

  function rows() {
    const out = [];
    for (const g of (app.groups || []).filter((k) => TABS[tab].groups.includes(k.id))) {
      const seen = new Set();
      for (const m of g.models) {
        if (m.base && seen.has(m.base)) continue;
        seen.add(m.base);
        const family = m.base ? g.models.filter((k) => k.base === m.base).sort((a, b) => EFFORT.indexOf(a.effort) - EFFORT.indexOf(b.effort)) : [m];
        const active = family.find((k) => `${g.id}:${k.id}` === app.settings.model);
        const start = active || family.find((k) => k.effort === 'medium') || family[0];
        out.push({
          group: g, family, active, ref: `${g.id}:${start.id}`, name: m.base || m.name,
          about: ABOUT[`${g.id}:${m.id}`] || (TABS[tab].name === 'Local' ? `${g.name}, ${m.vision ? 'reads pictures' : 'text only'}` : family.length > 1 ? `${family.length} effort levels` : ''),
        });
      }
    }
    return out;
  }

  function draw() {
    const all = rows();
    seg.replaceChildren(...TABS.map((t, i) => {
      const live = (app.groups || []).some((g) => t.groups.includes(g.id) && g.models.length);
      return h('button', { type: 'button', role: 'tab', 'aria-selected': String(i === tab), class: `${i === tab ? 'on' : ''} ${live ? '' : 'off'}`, onclick: () => { tab = i; draw(); } }, t.name);
    }));
    const notes = (app.groups || []).filter((g) => TABS[tab].groups.includes(g.id) && g.note);
    list.replaceChildren(...(all.length ? all.map((r) => h('button', {
      type: 'button', role: 'option', 'aria-selected': String(Boolean(r.active)), class: r.active ? 'on' : '',
      onclick: () => { choose(r.ref); if (r.family.length > 1) { draw(); place(); } else shut(); },
    }, h('span', {}, h('b', {}, r.name), r.about && h('small', {}, r.about)), h('i', { class: 'tick' }))) : [h('div', { class: 'pnone' }, app.groups
      ? [h('b', {}, tab === 3 ? 'No local server is running' : `${TABS[tab].name} is not installed`), h('small', {}, tab === 3 ? 'Start Ollama or LM Studio. Its models show up here.' : notes.map((n) => n.note).join(' '))]
      : h('small', {}, 'Looking for models'))]));
    const cur = all.find((r) => r.active && r.family.length > 1);
    const bits = [];
    if (cur) {
      bits.push(h('span', {}, 'Effort'), h('div', { class: 'effort', role: 'group', 'aria-label': 'Effort' }, cur.family.map((m) => h('button', {
        type: 'button', class: m === cur.active ? 'on' : '', 'aria-pressed': String(m === cur.active), onclick: () => { choose(`${cur.group.id}:${m.id}`); draw(); },
      }, EFFORT_NAME[m.effort]))));
    } else if (tab === 3) bits.push(h('button', { type: 'button', class: 'link', onclick: () => { shut(); addresses().catch((e) => toast(e.message)); } }, icon('settings'), 'Server addresses'));
    foot.replaceChildren(...bits);
    foot.hidden = !bits.length;
  }

  function place() {
    const a = anchor.getBoundingClientRect();
    box.style.width = `${Math.min(340, innerWidth - 16)}px`;
    box.style.left = `${Math.max(8, Math.min(a.left - 4, innerWidth - box.offsetWidth - 8))}px`;
    box.style.bottom = `${innerHeight - a.top + 8}px`;
    list.style.maxHeight = `${Math.max(120, Math.min(320, a.top - 130))}px`;
  }

  const outside = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) shut(); };
  const keys = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); shut(); anchor.focus(); return; }
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const side = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (d) {
      e.preventDefault();
      const all = [...list.querySelectorAll('button')];
      all[(all.indexOf(document.activeElement) + d + all.length) % all.length]?.focus();
    } else if (side && !foot.contains(document.activeElement)) { tab = (tab + side + TABS.length) % TABS.length; draw(); list.querySelector('button')?.focus(); }
  };
  function shut() {
    box.remove();
    anchor.classList.remove('open');
    removeEventListener('pointerdown', outside, true);
    removeEventListener('keydown', keys, true);
    removeEventListener('resize', place);
  }
  box.close = shut;

  anchor.classList.add('open');
  document.body.append(box);
  draw();
  place();
  addEventListener('pointerdown', outside, true);
  addEventListener('keydown', keys, true);
  addEventListener('resize', place);
  (list.querySelector('.on') || list.querySelector('button'))?.focus({ preventScroll: true });
  list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  // Servers come and go, so look again each time it opens.
  loadModels().then(() => { if (box.isConnected) draw(); }).catch((e) => toast(e.message));
  return null;
}
