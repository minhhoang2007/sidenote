import MarkdownIt from 'markdown-it';
import katexPlugin from '@vscode/markdown-it-katex';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import latex from 'highlight.js/lib/languages/latex';
import haskell from 'highlight.js/lib/languages/haskell';
import matlab from 'highlight.js/lib/languages/matlab';
import verilog from 'highlight.js/lib/languages/verilog';
import x86 from 'highlight.js/lib/languages/x86asm';
import scala from 'highlight.js/lib/languages/scala';
import julia from 'highlight.js/lib/languages/julia';

for (const [k, v] of Object.entries({ latex, haskell, matlab, verilog, x86asm: x86, scala, julia })) hljs.registerLanguage(k, v);
export { hljs };

export const highlight = (code, lang) => {
  if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  return new MarkdownIt().utils.escapeHtml(code);
};

const make = (html) => {
  const md = new MarkdownIt({ html, linkify: true, typographer: false, highlight });
  md.use(katexPlugin.default || katexPlugin, { throwOnError: false });
  return md;
};
const docMd = make(true);
const chatMd = make(false);

// Models often write \( \) and \[ \]. Leave code alone.
const dollars = (s) => s.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((p, i) => (i % 2 ? p
  : p.replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `$$${m}$$`).replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => `$${m.trim()}$`))).join('');

// Keep a comma or full stop on the same line as the formula before it.
function glue(frag) {
  for (const k of frag.querySelectorAll('.katex')) {
    if (k.parentElement?.closest('.katex-display')) continue;
    const m = k.nextSibling?.nodeType === 3 && /^[.,;:!?)\]]+/.exec(k.nextSibling.data);
    if (!m) continue;
    k.nextSibling.data = k.nextSibling.data.slice(m[0].length);
    const s = document.createElement('span');
    s.className = 'nobr';
    k.replaceWith(s);
    s.append(k, m[0]);
  }
  return frag;
}

DOMPurify.addHook('afterSanitizeAttributes', (n) => {
  if (n.tagName === 'A' && n.getAttribute('href') && !n.getAttribute('href').startsWith('#')) { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noreferrer'); }
});

export function clean(html, opts = {}) {
  return DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'link', 'meta'], ...opts });
}

export function renderDoc(text) {
  const src = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const frag = clean(docMd.render(dollars(src)), { FORBID_ATTR: ['id'] });
  for (const li of frag.querySelectorAll('li')) {
    const t = li.firstChild?.nodeType === 3 ? li.firstChild : li.querySelector(':scope > p')?.firstChild;
    const m = t?.nodeType === 3 && /^\[([ xX])\] /.exec(t.data);
    if (m) { t.data = `${m[1] === ' ' ? '☐' : '☑'} ${t.data.slice(4)}`; li.classList.add('task'); }
  }
  return glue(frag);
}

// Images are dropped here so an answer can never make the page call an outside address.
export function renderChat(text, onCite, labelOf) {
  const frag = clean(chatMd.render(dollars(text)), { FORBID_TAGS: ['style', 'img', 'form', 'input', 'iframe', 'video', 'audio', 'source'] });
  const walk = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let t = walk.nextNode(); t; t = walk.nextNode()) if (t.data.includes('[[') && !t.parentElement?.closest('code,pre,.katex')) texts.push(t);
  for (const t of texts) {
    const bits = t.data.split(/(\[\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]\])/);
    if (bits.length < 2) continue;
    t.replaceWith(...bits.flatMap((b, i) => (i % 2 ? b.match(/\d+/g).map((d) => {
      const n = Number(d);
      const label = labelOf(n);
      if (!label) return '';
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'cite';
      el.textContent = label.length > 26 ? `${label.slice(0, 25)}…` : label;
      el.title = `Go to ${label}`;
      el.onclick = () => onCite(n);
      return el;
    }) : [b])));
  }
  return glue(frag);
}
