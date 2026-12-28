import { h, icon, iconButton, call, toast, dialog } from './dom.js';
import { renderChat } from './markdown.js';
import { pick, chunks } from './context.js';
import { currentModel } from './state.js';
import { pickModel } from './picker.js';

export class Chat {
  constructor(tab) {
    this.tab = tab;
    this.messages = tab.doc.chat;
    this.pending = [];
    this.list = h('div', { class: 'msgs', role: 'log', 'aria-label': 'Conversation' });
    this.input = h('textarea', {
      rows: 1, placeholder: 'Ask about this file', 'aria-label': 'Your question',
      oninput: () => this.grow(),
      onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(); } },
    });
    this.tray = h('div', { class: 'tray' });
    this.modelSlot = h('div', { class: 'modelslot' });
    this.sendBtn = h('button', { type: 'button', class: 'send', onclick: () => (this.busy ? this.stop() : this.send()) });
    this.hint = h('div', { class: 'hint' });
    this.el = h('div', { class: 'chat' }, this.list,
      h('div', { class: 'composer' }, h('div', { class: 'box' }, this.tray, this.input,
        h('div', { class: 'under' }, this.modelSlot, this.sendBtn)), this.hint));
    this.list.addEventListener('scroll', () => { this.stick = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 60; });
    this.stick = true;
    this.renderAll();
    this.setBusy(false);
    this.refresh();
    if (tab.doc.running) this.follow();
  }

  refresh() {
    const m = currentModel();
    this.hint.textContent = m && !m.vision && this.pending.some((s) => s.image)
      ? (this.pending.some((s) => !s.text) ? `${m.name} cannot see pictures, and this selection has no text. Pick another model to ask about it.` : `${m.name} reads text only, so it gets the text of your selection, not the picture.`)
      : '';
  }

  grow() {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(this.input.scrollHeight, 200)}px`;
  }

  setBusy(b) {
    this.busy = b;
    this.sendBtn.replaceChildren(icon(b ? 'stop' : 'send'));
    this.sendBtn.title = b ? 'Stop' : 'Send';
    this.sendBtn.setAttribute('aria-label', this.sendBtn.title);
    this.sendBtn.classList.toggle('busy', b);
    this.tab.onbusy?.(b);
  }

  attach(s) {
    this.pending.push(s);
    this.drawTray();
    this.input.focus();
  }

  drawTray() {
    this.tray.replaceChildren(...this.pending.map((s) => h('div', { class: `att ${s.image ? '' : 'txt'}` },
      s.image ? h('img', { src: s.image, alt: 'Selected area' }) : h('q', {}, s.text.slice(0, 160)),
      h('span', {}, s.label),
      iconButton('x', 'Remove', () => { this.pending = this.pending.filter((k) => k !== s); this.drawTray(); }))));
    this.refresh();
  }

  // ---- messages ----

  renderAll() {
    this.list.replaceChildren();
    if (!this.messages.length) {
      this.list.append(h('p', { class: 'blank' }, 'Snip a part of the page, or select text and choose Ask from the Edit menu. This chat stays with the file.'));
    } else for (const m of this.messages) this.list.append(this.bubble(m));
    this.tab.viewer.setSnips(this.messages.flatMap((m) => (m.snips || []).map((s) => ({ ...s, message: m.id }))));
    this.down();
  }

  here() { const n = this.tab.viewer.current(); return { n, label: this.tab.viewer.unit(n)?.label || 'the start' }; }

  bubble(m) {
    if (m.role === 'user') {
      return h('div', { class: 'msg user', 'data-id': m.id },
        (m.snips || []).map((s) => h('button', { type: 'button', class: `ref ${s.image ? '' : 'txt'}`, title: `Go to ${s.label}`, onclick: () => this.tab.viewer.goto(s.n, s.rect) },
          s.image ? h('img', { src: `/api/docs/${this.tab.doc.id}/snips/${s.id}`, alt: `Selection from ${s.label}`, onload: () => this.down() }) : h('q', {}, s.text.slice(0, 220)),
          h('span', {}, s.label))),
        m.text && h('p', {}, m.text));
    }
    const el = h('div', { class: 'msg ai', 'data-id': m.id }, h('div', { class: 'prose' }));
    this.fill(el, m);
    return el;
  }

  fill(el, m) {
    const v = this.tab.viewer;
    el.firstChild.replaceChildren(renderChat(m.text || '', (n) => v.goto(n), (n) => v.unit(n)?.label));
    el.querySelector('.foot')?.remove();
    el.querySelector('.err')?.remove();
    if (m.live) return;
    if (m.error) el.append(h('div', { class: 'err' }, m.error));
    el.append(h('div', { class: 'foot' }, h('span', {}, `${m.modelName || m.model}${m.stopped ? ', stopped' : ''}`),
      m.text && iconButton('copy', 'Copy answer', () => navigator.clipboard.writeText(m.text.replace(/\[\[(\d+)\]\]/g, (_, n) => `(${v.unit(n)?.label || n})`)).then(() => toast('Answer copied')))));
  }

  down() { if (this.stick) this.list.scrollTop = this.list.scrollHeight; }

  reveal(id) {
    const el = this.list.querySelector(`[data-id="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    el.classList.add('lit');
    setTimeout(() => el.classList.remove('lit'), 1400);
  }

  // ---- asking ----

  async send(preset) {
    const text = (preset ?? this.input.value).trim();
    if ((!text && !this.pending.length) || this.busy) return;
    const model = currentModel() || pickModel();
    if (!model) return;
    const v = this.tab.viewer;
    const snips = this.pending;
    const here = this.here();
    this.setBusy(true);
    try {
      await v.textReady;
      const focus = snips[0]?.n || here.n;
      const ctx = pick(v.units, { query: `${text} ${snips.map((s) => s.text).join(' ')}`, current: focus, budget: model.budget });
      const pageImages = v.scanned && model.vision && !snips.some((s) => s.image) ? [await v.pageImage(here.n)] : [];
      await this.post({ text, kind: 'ask', here, context: ctx.text, scope: ctx.scope, pageImages, snips }, model);
      if (preset === undefined) { this.input.value = ''; this.grow(); }
      this.pending = [];
      this.drawTray();
    } catch (e) { this.setBusy(false); toast(e.message); }
  }

  async scan() {
    if (this.busy) return;
    const model = currentModel() || pickModel();
    if (!model) return;
    const v = this.tab.viewer;
    this.setBusy(true);
    try {
      await v.textReady;
      const body = { text: 'Summarize this file', kind: 'scan', snips: [] };
      if (v.scanned) {
        if (!model.vision) throw new Error(`This file has no selectable text, and ${model.name} cannot see pictures. Pick another model.`);
        const max = 20;
        const list = v.units.slice(0, max);
        if (v.units.length > max) { body.text = `Summarize this file (first ${max} pages)`; toast(`This is a scan, so only the first ${max} pages are sent as pictures.`); }
        body.pageImages = [];
        for (const u of list) body.pageImages.push(await v.pageImage(u.n));
        body.context = list.map((u, i) => `[[${u.n}]] ${u.label}: page image ${i + 1}`).join('\n');
        body.scope = 'all';
      } else {
        const parts = chunks(v.units, model.budget);
        if (!parts.length) throw new Error('This file has no text to read.');
        if (parts.length > 1) body.chunks = parts; else { body.context = parts[0]; body.scope = 'all'; }
      }
      await this.post(body, model);
    } catch (e) { this.setBusy(false); toast(e.message); }
  }

  async post(body, model) {
    const { user } = await call(`docs/${this.tab.doc.id}/ask`, { method: 'POST', json: { ...body, model: model.ref, modelName: model.name } });
    this.messages.push(user);
    this.stick = true;
    if (this.messages.length === 1) this.renderAll();
    else {
      this.list.append(this.bubble(user));
      this.tab.viewer.setSnips([...this.tab.viewer.snips, ...user.snips.map((s) => ({ ...s, message: user.id }))]);
    }
    this.down();
    this.follow();
  }

  // The server writes the answer even if this page is closed; this just watches it.
  follow() {
    this.setBusy(true);
    const live = { role: 'assistant', text: '', live: true };
    const el = h('div', { class: 'msg ai live' }, h('div', { class: 'prose' }), h('div', { class: 'wait' }, 'Starting'));
    const wait = el.lastChild;
    this.list.append(el);
    this.down();
    let timer = 0;
    const paint = () => { timer = 0; this.fill(el, live); this.down(); };
    const es = this.es = new EventSource(`/api/docs/${this.tab.doc.id}/stream`);
    es.onmessage = async ({ data }) => {
      const ev = JSON.parse(data);
      if (ev.text !== undefined) live.text = ev.text;
      if (ev.delta) live.text += ev.delta;
      if (ev.status !== undefined) wait.textContent = ev.status;
      wait.hidden = Boolean(live.text);
      if (ev.done === undefined) { timer ||= setTimeout(paint, 90); return; }
      es.close();
      clearTimeout(timer);
      el.remove();
      let m = ev.done;
      if (!m) m = (await call(`docs/${this.tab.doc.id}`).catch(() => ({ chat: [] }))).chat.at(-1);
      if (m?.role === 'assistant' && (m.text || m.error)) { this.messages.push(m); this.list.append(this.bubble(m)); }
      this.setBusy(false);
      this.down();
    };
  }

  stop() { call(`docs/${this.tab.doc.id}/stop`, { method: 'POST' }).catch((e) => toast(e.message)); }

  async clear() {
    const ok = await dialog({ title: 'Clear this chat?', text: `All questions and answers for ${this.tab.doc.name} will be deleted. This cannot be undone.`, choices: [{ label: 'Clear chat', value: true, danger: true }] });
    if (!ok) return;
    try {
      await call(`docs/${this.tab.doc.id}/chat`, { method: 'DELETE' });
      this.messages.length = 0;
      this.renderAll();
    } catch (e) { toast(e.message); }
  }

  asMarkdown() {
    const v = this.tab.viewer;
    const cites = (t) => t.replace(/\[\[([\d,\s–-]+)\]\]/g, (_, l) => `(${l.match(/\d+/g).map((n) => v.unit(n)?.label || n).join(', ')})`);
    return `# ${this.tab.doc.name}\n\n${this.messages.map((m) => (m.role === 'user'
      ? `## ${m.text || 'Explain this selection.'}\n${(m.snips || []).map((s) => `\n> ${s.label}: ${s.text.replace(/\n/g, '\n> ')}\n`).join('')}`
      : cites(m.text || ''))).join('\n\n')}\n`;
  }

  destroy() { this.es?.close(); }
}
