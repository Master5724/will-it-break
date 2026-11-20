/* Bundles the web page into site/dist (what GitHub Pages serves). */
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'site', 'dist');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
await build({
  entryPoints: [join(ROOT, 'site', 'main.ts')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  outfile: join(OUT, 'app.js'),
});
for (const f of ['index.html', 'style.css']) cpSync(join(ROOT, 'site', f), join(OUT, f));
cpSync(join(ROOT, 'indexes'), join(OUT, 'indexes'), { recursive: true });
console.log('site/dist ready');
