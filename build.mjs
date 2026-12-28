// Bundles src/ into public/. Only needed after changing something in src/.
import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

await rm('public', { recursive: true, force: true });
await mkdir('public');
const common = { bundle: true, minify: true, target: 'safari17', logLevel: 'warning', legalComments: 'none' };
await build({
  ...common, entryPoints: { shell: 'src/shell.js', main: 'src/main.css' }, outdir: 'public', format: 'esm', splitting: true, chunkNames: 'chunks/[name]-[hash]',
  assetNames: 'fonts/[name]', loader: { '.svg': 'text', '.woff2': 'file', '.woff': 'empty', '.ttf': 'empty' },
});
await build({ ...common, entryPoints: ['src/sheet.js'], outdir: 'public', format: 'iife' });
await cp('src/shell.html', 'public/shell.html');
