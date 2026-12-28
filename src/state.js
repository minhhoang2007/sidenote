import { call, toast, dialog, debounce } from './dom.js';

export const app = { settings: {}, groups: null, modelButton: null, onmodel() {} };

let waiting = {};
const push = debounce(() => {
  const json = waiting;
  waiting = {};
  call('settings', { method: 'PUT', json }).catch((e) => toast(e.message));
}, 150);
export function saveSettings(patch) { Object.assign(app.settings, patch); Object.assign(waiting, patch); push(); }

export async function loadModels() {
  [app.groups, app.services] = await Promise.all([call('models'), call('services')]);
  app.onmodel();
}

export function currentModel() {
  const ref = app.settings.model;
  for (const g of app.groups || []) for (const m of g.models) if (`${g.id}:${m.id}` === ref) return { ...m, ref, group: g.name };
  return null;
}

export async function addresses() {
  const cur = (await call('settings')).urls;
  for (const [key, name] of [['ollama', 'Ollama'], ['lmstudio', 'LM Studio or any OpenAI-style server']]) {
    const v = await dialog({ title: name, text: 'Address of the server on this computer or your network.', input: { value: cur[key] }, choices: [{ label: 'Save' }] });
    if (v === null) return;
    if (!/^https?:\/\/[^\s/]+/.test(v.trim())) { toast('The address has to start with http:// or https://'); return; }
    cur[key] = v.trim();
  }
  await call('settings', { method: 'PUT', json: { urls: cur } });
  await loadModels();
}
