// Builds the standalone browser bundles:
//   dist/embed.js      — script-embed loader (IIFE), served by the web app at /embed.js
//   dist/sdk/index.js  — ESM SDK with code-split chunks (hls.js and provider adapters load lazily)
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = (p) => path.join(root, 'dist', p);
rmSync(out(''), { recursive: true, force: true });

await build({
  entryPoints: [path.join(root, 'src/embed.ts')],
  outfile: out('embed.js'),
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2019',
  legalComments: 'none',
});
await build({
  entryPoints: [path.join(root, 'src/index.ts')],
  outdir: out('sdk'),
  bundle: true,
  minify: true,
  splitting: true,
  format: 'esm',
  target: 'es2020',
  legalComments: 'none',
  metafile: true,
});

const size = (f) => gzipSync(readFileSync(out(f))).length;
console.log(
  `embed.js ${(size('embed.js') / 1024).toFixed(1)} KB gz, sdk/index.js ${(size('sdk/index.js') / 1024).toFixed(1)} KB gz`,
);
