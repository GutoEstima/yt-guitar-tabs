// Run the desktop app from the source tree: node desktop/dev.js
import {readFileSync} from 'node:fs';
import {resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {start} from './main.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
start(path => {
  const file = resolve(publicDir, '.' + decodeURIComponent(path));
  if (!file.startsWith(resolve(publicDir) + sep)) return null;
  try { return readFileSync(file); } catch { return null; }
});
