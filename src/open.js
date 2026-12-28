// Picks the right viewer for a file.
import { extOf } from './dom.js';
import * as flow from './flowview.js';

const has = (list, ext) => list.split(' ').includes(ext);

export async function openViewer(doc) {
  const ext = extOf(doc.name);
  const get = async (which) => {
    const res = await fetch(`/api/docs/${doc.id}/${which}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'The file could not be read.');
    return res;
  };
  const converted = async () => {
    const res = await get('converted');
    const type = res.headers.get('content-type');
    if (type.includes('html')) return flow.html(await res.text());
    return flow.image(await res.blob(), doc.name);
  };

  if (has('doc rtf odt odp ppt pps ppsx key pages webarchive heic heif tif tiff', ext)) return converted();
  const buf = await (await get('file')).arrayBuffer();
  if (has('png jpg jpeg gif webp bmp avif ico svg', ext)) {
    const type = ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    return flow.image(new Blob([buf], { type }), doc.name);
  }
  if (has('xlsx xlsm xlsb xls ods csv tsv tab', ext)) return flow.sheet(buf, doc.name);
  if (ext === 'epub') return flow.epub(buf);
  if (has('docx docm dotx', ext)) return flow.docx(buf);
  if (has('pptx pptm potx', ext)) return flow.pptx(buf);
  const text = decode(buf);
  if (text === null) throw new Error(`Sidenote cannot read .${ext || 'this'} files. Export it as PDF and open that instead.`);
  if (ext === 'ipynb') return flow.notebook(text);
  if (has('md markdown mdown mkd mdx qmd rmd', ext)) return flow.markdown(text);
  if (has('html htm xhtml mhtml', ext)) return flow.html(text);
  return flow.code(text, doc.name);
}

function decode(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  if (b.subarray(0, 8000).includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
}
