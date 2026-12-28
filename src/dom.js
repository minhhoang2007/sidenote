import * as icons from './icons.js';

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}

export function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = icons[name];
  const svg = t.content.querySelector('svg');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

export const iconButton = (name, label, onclick, extra = {}) =>
  h('button', { type: 'button', title: label, 'aria-label': label, onclick, ...extra, class: `ib ${extra.class || ''}` }, icon(name));

export async function call(path, opts = {}) {
  const { json, ...rest } = opts;
  if (json !== undefined) {
    rest.body = JSON.stringify(json);
    rest.headers = { 'content-type': 'application/json' };
  }
  let res;
  try { res = await fetch(`/api/${path}`, rest); } catch {
    throw new Error('Sidenote is not running. Start it again, then reload this page.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

let toastTimer;
export function toast(text) {
  let t = document.querySelector('.toast');
  if (!t) document.body.append(t = h('div', { class: 'toast', role: 'status' }));
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 4500);
}

// A small modal. Resolves with the chosen value, or null when dismissed.
export function dialog({ title, text, input, choices }) {
  return new Promise((resolve) => {
    const field = input && h('input', { type: 'text', placeholder: input.placeholder || '', value: input.value || '', 'aria-label': title });
    const done = (v) => { d.close(); d.remove(); resolve(v); };
    const d = h('dialog', { oncancel: (e) => { e.preventDefault(); done(null); } },
      h('form', { onsubmit: (e) => { e.preventDefault(); const c = choices[0]; done(field ? field.value : c.value); } },
        h('h2', {}, title), text && h('p', {}, text), field,
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn', onclick: () => done(null) }, 'Cancel'),
          ...choices.slice().reverse().map((c) => h('button', {
            type: 'button', class: `btn ${c === choices[0] ? 'main' : ''} ${c.danger ? 'danger' : ''}`,
            onclick: () => done(field ? field.value : c.value),
          }, c.label)))));
    document.body.append(d);
    d.showModal();
    (field || d.querySelector('.main')).focus();
  });
}

export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const extOf = (name) => (/\.([^.]+)$/.exec(name)?.[1] || '').toLowerCase();
