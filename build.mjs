import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

await rm('public', { recursive: true, force: true });
await mkdir('public');
const win = process.platform === 'win32' || Boolean(process.env.SIDENOTE_WIN);
const common = { bundle: true, minify: true, target: win ? 'chrome120' : 'safari17', logLevel: 'warning', legalComments: 'none' };
const entries = win
  ? { shell: 'src/shell.js', main: 'src/main.css', win: 'src/win.js', wincss: 'src/win.css' }
  : { shell: 'src/shell.js', main: 'src/main.css' };
await build({
  ...common, entryPoints: entries, outdir: 'public', format: 'esm', splitting: true, chunkNames: 'chunks/[name]-[hash]',
  assetNames: 'fonts/[name]', loader: { '.svg': 'text', '.woff2': 'file', '.woff': 'empty', '.ttf': 'empty' },
});
await build({ ...common, entryPoints: ['src/sheet.js'], outdir: 'public', format: 'iife' });
await cp('src/shell.html', 'public/shell.html');
if (win) {
  await cp('src/win.html', 'public/win.html');
  const pdf = 'node_modules/pdfjs-dist';
  await mkdir('public/vendor', { recursive: true });
  await cp(`${pdf}/build/pdf.worker.min.mjs`, 'public/vendor/pdf.worker.min.mjs');
  for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) await cp(`${pdf}/${d}`, `public/vendor/${d}`, { recursive: true });
}
