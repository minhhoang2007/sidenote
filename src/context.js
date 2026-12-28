// Decides which parts of the document go along with a question.
const words = (s) => (s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []);
const part = (u) => `[[${u.n}]] ${u.label}\n${u.text.trim()}`;

export function pick(units, { query, current, budget }) {
  const full = units.filter((u) => u.text.trim());
  const total = full.reduce((n, u) => n + u.text.length + u.label.length + 12, 0);
  if (!full.length) return { text: '', scope: 'none' };
  const limit = Math.min(budget, 60000);
  if (total <= limit) return { text: full.map(part).join('\n\n'), scope: 'all' };

  // Too long to send whole: take what is around the reader, then the parts that best match the question.
  const q = new Set(words(query));
  const docs = full.map((u) => ({ u, w: words(u.text) }));
  const avg = docs.reduce((n, d) => n + d.w.length, 0) / docs.length || 1;
  const df = new Map();
  for (const d of docs) for (const w of new Set(d.w)) if (q.has(w)) df.set(w, (df.get(w) || 0) + 1);
  for (const d of docs) {
    const tf = new Map();
    for (const w of d.w) if (q.has(w)) tf.set(w, (tf.get(w) || 0) + 1);
    d.score = 0;
    for (const [w, f] of tf) d.score += Math.log(1 + (docs.length - df.get(w) + 0.5) / (df.get(w) + 0.5)) * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.w.length / avg));
  }
  const gap = (u) => u.n - current;
  const near = docs.filter((d) => gap(d.u) >= -2 && gap(d.u) <= 1).sort((a, b) => Math.abs(gap(a.u)) - Math.abs(gap(b.u)));
  const order = [...near, ...docs.filter((d) => d.score > 0 && !near.includes(d)).sort((a, b) => b.score - a.score)];
  const chosen = [];
  let used = 0;
  for (const d of order) {
    const t = part(d.u);
    if (used + t.length > limit) { if (!chosen.length) chosen.push({ n: d.u.n, t: t.slice(0, limit) }); continue; }
    chosen.push({ n: d.u.n, t });
    used += t.length + 2;
  }
  return { text: chosen.sort((a, b) => a.n - b.n).map((c) => c.t).join('\n\n'), scope: 'some' };
}

// Split the whole document into pieces a model can read one at a time.
export function chunks(units, budget) {
  const out = [];
  let cur = '';
  for (const u of units) {
    if (!u.text.trim()) continue;
    let t = part(u);
    while (t.length > budget) {
      if (cur) { out.push(cur); cur = ''; }
      out.push(t.slice(0, budget));
      t = `[[${u.n}]] ${u.label} (continued)\n${t.slice(budget)}`;
    }
    if (cur.length + t.length + 2 > budget) { out.push(cur); cur = ''; }
    cur += (cur ? '\n\n' : '') + t;
  }
  if (cur) out.push(cur);
  return out;
}
