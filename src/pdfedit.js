import { PDFDocument, BlendMode, rgb, LineCapStyle, PDFName, PDFHexString, degrees } from 'pdf-lib';
import { COLORS, INKS } from './pdfview.js';

const color = (hex) => rgb(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));

async function open(bytes) {
  try { return await PDFDocument.load(bytes); } catch (e) {
    throw new Error(/encrypt/i.test(e.message) ? 'This PDF is protected, so a changed copy cannot be saved.' : `This PDF could not be edited: ${e.message}`);
  }
}

export async function annotated(bytes, marks = [], rots = {}) {
  const pdf = await open(bytes);
  const pages = pdf.getPages();
  pages.forEach((page, i) => {
    const r = rots[String(i + 1)];
    if (r !== undefined) page.setRotation(degrees(((r % 360) + 360) % 360));
  });
  for (const m of marks) {
    const page = pages[m.n - 1];
    if (!page) continue;
    const box = page.getCropBox();
    const X = (x) => box.x + x * box.width;
    const Y = (y) => box.y + (1 - y) * box.height;
    if (m.type === 'pen') {
      for (let i = 1; i < (m.points || []).length; i++) {
        const [a, b] = [m.points[i - 1], m.points[i]];
        page.drawLine({ start: { x: X(a[0]), y: Y(a[1]) }, end: { x: X(b[0]), y: Y(b[1]) }, thickness: 2, color: color(INKS[m.color] || INKS.yellow), lineCap: LineCapStyle.Round });
      }
    } else if (m.type === 'note') {
      const c = COLORS[m.color] || COLORS.yellow;
      const ref = pdf.context.register(pdf.context.obj({
        Type: 'Annot', Subtype: 'Text', Name: 'Note', Open: false, F: 4,
        Rect: [X(m.x) - 10, Y(m.y) - 10, X(m.x) + 10, Y(m.y) + 10],
        C: [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255),
        Contents: PDFHexString.fromText(m.text || ''), T: PDFHexString.fromText('Sidenote'),
      }));
      const list = page.node.Annots();
      if (list) list.push(ref); else page.node.set(PDFName.of('Annots'), pdf.context.obj([ref]));
    } else {
      for (const r of m.rects || []) {
        if (m.type === 'underline') page.drawRectangle({ x: X(r.x), y: Y(r.y + r.h) - 1.6, width: r.w * box.width, height: 1.6, color: color(INKS[m.color] || INKS.yellow) });
        else page.drawRectangle({ x: X(r.x), y: Y(r.y + r.h), width: r.w * box.width, height: r.h * box.height, color: color(COLORS[m.color] || COLORS.yellow), blendMode: BlendMode.Multiply });
      }
    }
  }
  return pdf.save();
}

export function parsePages(text, max) {
  const out = [];
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(part);
    if (!m) throw new Error(`“${part}” is not a page or range in this file.`);
    const a = Number(m[1]);
    const b = Number(m[2] || a);
    if (a < 1 || b > max || a > b) throw new Error(`“${part}” is not a page or range in this file.`);
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  if (!out.length) throw new Error('Type at least one page number.');
  return out;
}

export async function extract(bytes, indexes) {
  const src = await open(bytes);
  const out = await PDFDocument.create();
  for (const p of await out.copyPages(src, indexes)) out.addPage(p);
  return out.save();
}

export async function merge(list) {
  const out = await PDFDocument.create();
  for (const bytes of list) {
    const src = await open(bytes);
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
  }
  return out.save();
}
