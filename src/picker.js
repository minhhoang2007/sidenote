// The model picker: one tab per provider, a list of models, and an effort switch where a model has one.
import { h, icon, call, toast } from './dom.js';
import { app, saveSettings, loadModels, addresses } from './state.js';

const TABS = [
  { name: 'Claude', groups: ['claude'] },
  { name: 'ChatGPT', groups: ['codex'], none: ['Sign in with ChatGPT', 'Install Codex CLI and run "codex login". Or add an OpenAI key under API.'] },
  { name: 'Gemini', groups: ['antigravity', 'gemini'] },
  { name: 'Local', groups: ['ollama', 'lmstudio'], none: ['No local server is running', 'Start Ollama or LM Studio. Its models show up here.'] },
  { name: 'API', groups: ['api'], none: ['Use your own key', 'Works with any service that speaks the OpenAI API.'] },
];
const SERVICES = [
  ['openai', 'OpenAI', 'https://api.openai.com/v1'], ['openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1'], ['deepseek', 'DeepSeek', 'https://api.deepseek.com/v1'],
  ['mistral', 'Mistral', 'https://api.mistral.ai/v1'], ['groq', 'Groq', 'https://api.groq.com/openai/v1'], ['xai', 'xAI', 'https://api.x.ai/v1'],
];
const ABOUT = {
  'claude:sonnet': 'Good for most questions', 'claude:opus': 'Deeper reasoning', 'claude:haiku': 'Quick answers', 'claude:fable': 'For the hardest questions',
  'gemini:auto': 'Chooses a model for you', 'gemini:pro': 'Deeper reasoning', 'gemini:flash': 'Quick answers', 'gemini:flash-lite': 'Lightest and quickest',
};
const EFFORT = ['low', 'medium', 'high', 'xhigh', 'max'];
export const EFFORT_NAME = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' };

export const providerOf = (ref = '') => TABS.findIndex((t) => t.groups.includes(ref.split(':')[0]));

export function pickModel() {
  const open = document.querySelector('.picker');
  if (open) { open.close(); return null; }
  const anchor = app.modelButton;
  let tab = Math.max(0, providerOf(app.settings.model));
  let query = '';
  let form = null;

  const search = h('input', { type: 'search', class: 'psearch', placeholder: 'Search models', 'aria-label': 'Search models', oninput: () => { query = search.value.trim().toLowerCase(); draw(); } });
  const seg = h('div', { class: 'ptabs', role: 'tablist' });
  const list = h('div', { class: 'plist', role: 'listbox', 'aria-label': 'Models' });
  const foot = h('div', { class: 'pfoot' });
  const box = h('div', { class: 'picker', role: 'dialog', 'aria-label': 'Choose a model' }, seg, search, list, foot);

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
          about: ABOUT[`${g.id}:${m.id}`] || m.about || (TABS[tab].name === 'Local' ? `${g.name}, ${m.vision ? 'reads pictures' : 'text only'}` : family.length > 1 ? `${family.length} effort levels` : ''),
        });
      }
    }
    return out;
  }

  function addForm() {
    let pick = SERVICES[0];
    const url = h('input', { type: 'text', placeholder: 'https://example.com/v1', 'aria-label': 'Address', spellcheck: 'false' });
    const key = h('input', { type: 'password', placeholder: 'API key', 'aria-label': 'API key', autocomplete: 'off' });
    const kind = h('select', { 'aria-label': 'Service', onchange: () => { pick = SERVICES[kind.selectedIndex]; url.hidden = Boolean(pick); (pick ? key : url).focus(); } },
      SERVICES.map((v) => h('option', {}, v[1])), h('option', {}, 'Other'));
    const host = /Mac/.test(navigator.platform) ? 'this Mac' : 'this computer';
    const say = h('p', { class: 'pnote' }, `The key is kept in a private file on ${host} and is sent only to this service.`);
    const save = h('button', { type: 'submit', class: 'btn main' }, 'Add');
    url.hidden = true;
    return h('form', {
      class: 'pform',
      onsubmit: async (e) => {
        e.preventDefault();
        const site = url.value.trim().replace(/^https?:\/\//, '').split(/[/:]/)[0];
        const [id, name, address] = pick || [site.toLowerCase().replace(/[^a-z0-9]+/g, '-'), site, url.value.trim()];
        save.disabled = true;
        say.className = 'pnote';
        say.textContent = 'Checking';
        try {
          await call('services', { method: 'PUT', json: { id, name, url: address, key: key.value } });
          form = null;
          await loadModels();
          draw();
        } catch (err) { say.textContent = err.message; say.className = 'pnote bad'; } finally { save.disabled = false; }
      },
    }, kind, url, key, say, h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => { form = null; draw(); } }, 'Cancel'), save));
  }

  function row(r) {
    return h('button', {
      type: 'button', role: 'option', 'aria-selected': String(Boolean(r.active)), class: r.active ? 'on' : '',
      onclick: () => { choose(r.ref); if (r.family.length > 1) { draw(); place(); } else shut(); },
    }, h('span', {}, h('b', {}, r.name), r.about && h('small', {}, r.about)), h('i', { class: 'tick' }));
  }

  function draw() {
    const here = TABS[tab];
    const groups = (app.groups || []).filter((g) => here.groups.includes(g.id));
    const all = form ? [] : rows();
    const shown = query ? all.filter((r) => `${r.name} ${r.ref} ${r.about}`.toLowerCase().includes(query)) : all;
    seg.replaceChildren(...TABS.map((t, i) => {
      const live = t.name === 'API' || (app.groups || []).some((g) => t.groups.includes(g.id) && g.models.length);
      return h('button', { type: 'button', role: 'tab', 'aria-selected': String(i === tab), class: `${i === tab ? 'on' : ''} ${live ? '' : 'off'}`, onclick: () => { tab = i; form = null; query = search.value = ''; draw(); } }, t.name);
    }));
    search.hidden = all.length < 13;
    if (form) list.replaceChildren(form);
    else if (shown.length) {
      // Name the source only when a tab mixes several.
      const mixed = new Set(shown.map((r) => r.group.id)).size > 1;
      let last = null;
      list.replaceChildren(...shown.slice(0, 200).flatMap((r) => {
        const head = mixed && r.group.id !== last ? [h('div', { class: 'phead' }, r.group.name)] : [];
        last = r.group.id;
        return [...head, row(r)];
      }));
    } else {
      const failed = here.name === 'API' && app.services?.length ? groups[0]?.note : null;
      const [title, text] = query ? ['No match', 'Try another name.'] : failed ? ['The service did not answer', failed] : here.none || [`${here.name} is not installed`, groups.map((g) => g.note).join(' ')];
      list.replaceChildren(h('div', { class: 'pnone' }, app.groups ? [h('b', {}, title), h('small', {}, text)] : h('small', {}, 'Looking for models')));
    }
    const cur = shown.find((r) => r.active && r.family.length > 1);
    const bits = [];
    if (cur) {
      bits.push(h('span', {}, 'Effort'), h('div', { class: 'effort', role: 'group', 'aria-label': 'Effort' }, cur.family.map((m) => h('button', {
        type: 'button', class: m === cur.active ? 'on' : '', 'aria-pressed': String(m === cur.active), onclick: () => { choose(`${cur.group.id}:${m.id}`); draw(); },
      }, EFFORT_NAME[m.effort]))));
    } else if (here.name === 'Local') bits.push(h('button', { type: 'button', class: 'link', onclick: () => { shut(); addresses().catch((e) => toast(e.message)); } }, icon('settings'), 'Server addresses'));
    else if (here.name === 'API' && !form) {
      bits.push(h('button', { type: 'button', class: 'link', onclick: () => { form = addForm(); draw(); form.querySelector('select').focus(); } }, icon('plus'), 'Add a service'), h('span', { class: 'gap' }),
        (app.services || []).map((v) => h('button', {
          type: 'button', class: 'tag', title: `Remove ${v.name}`, 'aria-label': `Remove ${v.name}`,
          onclick: async () => { try { app.services = await call(`services/${v.id}`, { method: 'DELETE' }); await loadModels(); draw(); } catch (e) { toast(e.message); } },
        }, v.name, icon('x'))));
    }
    foot.replaceChildren(...bits.flat());
    foot.hidden = !bits.length;
  }

  function place() {
    const a = anchor.getBoundingClientRect();
    box.style.width = `${Math.min(352, innerWidth - 16)}px`;
    box.style.left = `${Math.max(8, Math.min(a.left - 4, innerWidth - box.offsetWidth - 8))}px`;
    box.style.bottom = `${innerHeight - a.top + 8}px`;
    list.style.maxHeight = `${Math.max(120, Math.min(320, a.top - 130))}px`;
  }

  const outside = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) shut(); };
  const keys = (e) => {
    if (e.key !== 'Escape' && e.target.closest?.('input, select')) return;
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
