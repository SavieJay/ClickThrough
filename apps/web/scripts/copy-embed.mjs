// Copies the built embed loader into public/ so it's served at /embed.js.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const web = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = path.join(web, '../../packages/player/dist/embed.js');
if (!existsSync(src))
  throw new Error('Build the player first: pnpm --filter @clickthrough/player build');
mkdirSync(path.join(web, 'public'), { recursive: true });
copyFileSync(src, path.join(web, 'public/embed.js'));
