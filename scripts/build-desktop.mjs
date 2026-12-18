// Build the studio bundle and, with --exe, the Windows executable.
//   node scripts/build-desktop.mjs          -> public/estudio/app.js, sync-worker.js, model/
//   node scripts/build-desktop.mjs --exe    -> also dist/YTGuitarTabs.exe (needs Bun)
import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, sep} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'public/estudio');
const require = createRequire(import.meta.url);

rmSync(join(out, 'chunks'), {recursive: true, force: true});
await build({
  entryPoints: {app: join(root, 'estudio/main.js'), 'sync-worker': join(root, 'estudio/sync-worker.js'), 'transcribe-worker': join(root, 'estudio/transcribe-worker.js')},
  outdir: out, bundle: true, format: 'esm', splitting: true, minify: true, target: 'es2022',
  chunkNames: 'chunks/[name]-[hash]', logLevel: 'warning', legalComments: 'linked',
  define: {'process.env.NODE_ENV': '"production"'},
});
const model = join(dirname(require.resolve('@spotify/basic-pitch/package.json')), 'model');
rmSync(join(out, 'model'), {recursive: true, force: true});
cpSync(model, join(out, 'model'), {recursive: true});
const ortDist = join(root, 'node_modules/onnxruntime-web/dist');
rmSync(join(out, 'ort'), {recursive: true, force: true});
mkdirSync(join(out, 'ort'), {recursive: true});
for (const file of ['ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) cpSync(join(ortDist, file), join(out, 'ort', file));
console.log('Estúdio gerado em public/estudio');

if (process.argv.includes('--exe')) {
  const files = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (!entry.name.endsWith('.parts') && entry.name !== 'review-frames') walk(path); }
      else if (!entry.name.startsWith('.')) files.push(path);
    }
  };
  walk(join(root, 'public'));
  const lines = ["import {readFileSync} from 'node:fs';", "import {start} from './main.js';"];
  const map = [];
  files.forEach((file, i) => {
    const rel = relative(join(root, 'desktop'), file).split(sep).join('/');
    lines.push(`import f${i} from ${JSON.stringify(rel)} with {type: 'file'};`);
    map.push(`  ${JSON.stringify('/' + relative(join(root, 'public'), file).split(sep).join('/'))}: f${i},`);
  });
  lines.push('const files = {', ...map, '};');
  lines.push('start(path => { const file = files[decodeURIComponent(path)]; return file ? readFileSync(file) : null; });');
  const entry = join(root, 'desktop/entry.generated.js');
  writeFileSync(entry, lines.join('\n') + '\n');
  const target = process.env.BUN_TARGET || 'bun-windows-x64';
  const outfile = join(root, 'dist', target.includes('windows') ? 'YTGuitarTabs.exe' : 'YTGuitarTabs');
  mkdirSync(dirname(outfile), {recursive: true});
  const bun = process.env.BUN || 'bun';
  const args = ['build', '--compile', '--minify', '--target=' + target, '--outfile', outfile, entry];
  // Windows metadata flags only work when compiling on Windows (the GitHub Actions build).
  if (target.includes('windows') && process.platform === 'win32') args.push('--windows-title=YT Guitar Tabs', '--windows-publisher=GutoEstima', '--windows-description=Tabs sincronizadas com videos do YouTube');
  const result = spawnSync(bun, args, {stdio: 'inherit', cwd: root});
  if (result.status !== 0) process.exit(result.status || 1);
  console.log('Executável: ' + relative(root, outfile) + ' (' + (statSync(outfile).size / 1e6).toFixed(1) + ' MB)');
}
