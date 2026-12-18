// Locate or download yt-dlp, FFmpeg and Deno (yt-dlp needs a JavaScript runtime for YouTube).
import {spawn, spawnSync} from 'node:child_process';
import {createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const windows = process.platform === 'win32';
const exe = name => name + (windows ? '.exe' : '');

const DOWNLOADS = {
  'yt-dlp': {url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'},
  ffmpeg: {url: 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip', zip: true, files: ['ffmpeg.exe', 'ffprobe.exe']},
  deno: {url: 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip', zip: true, files: ['deno.exe']},
};

function onPath(name) {
  const probe = spawnSync(windows ? 'where' : 'which', [name], {encoding: 'utf8'});
  return probe.status === 0 ? probe.stdout.split(/\r?\n/)[0].trim() : null;
}

function findFile(dir, name) {
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { const found = findFile(path, name); if (found) return found; }
    else if (entry.name.toLowerCase() === name) return path;
  }
  return null;
}

async function download(url, target, onProgress) {
  const response = await fetch(url, {redirect: 'follow'});
  if (!response.ok || !response.body) throw new Error('Falha ao baixar ' + url + ' (' + response.status + ')');
  const total = Number(response.headers.get('content-length')) || 0;
  let received = 0;
  const counter = new TransformStream({transform(chunk, controller) {
    received += chunk.byteLength;
    if (total) onProgress?.(received / total);
    controller.enqueue(chunk);
  }});
  await pipeline(Readable.fromWeb(response.body.pipeThrough(counter)), createWriteStream(target + '.part'));
  renameSync(target + '.part', target);
}

export function createTools(binDir) {
  mkdirSync(binDir, {recursive: true});
  const local = name => join(binDir, exe(name));
  const paths = {};
  const resolve = name => {
    if (paths[name] && existsSync(paths[name])) return paths[name];
    if (existsSync(local(name))) return (paths[name] = local(name));
    const system = onPath(name);
    if (system) return (paths[name] = system);
    return null;
  };
  let installing = null;

  async function install(onStatus, names) {
    const needed = names.filter(name => !resolve(name));
    if (!needed.length) return;
    if (!windows) throw new Error('Instale ' + needed.join(', ') + ' no sistema para continuar.');
    for (const name of needed) {
      const spec = DOWNLOADS[name];
      const label = {ffmpeg: 'FFmpeg', deno: 'Deno', 'yt-dlp': 'yt-dlp'}[name];
      onStatus?.('Baixando ' + label + ' (só na primeira vez)', 0);
      if (!spec.zip) {
        await download(spec.url, local(name), p => onStatus?.('Baixando ' + label + ' (só na primeira vez)', p));
        continue;
      }
      const zip = join(binDir, name + '.zip');
      const temp = join(binDir, name + '-extract');
      await download(spec.url, zip, p => onStatus?.('Baixando ' + label + ' (só na primeira vez)', p));
      onStatus?.('Instalando ' + label, 1);
      rmSync(temp, {recursive: true, force: true});
      mkdirSync(temp, {recursive: true});
      // tar.exe ships with Windows 10 and later and reads zip files.
      const result = spawnSync('tar', ['-xf', zip, '-C', temp], {windowsHide: true});
      if (result.status !== 0) throw new Error('Não foi possível extrair ' + label);
      for (const file of spec.files) {
        const found = findFile(temp, file);
        if (!found) throw new Error(file + ' não encontrado no pacote');
        renameSync(found, join(binDir, file));
      }
      rmSync(temp, {recursive: true, force: true});
      rmSync(zip, {force: true});
    }
  }

  return {
    resolve,
    status() {
      return Object.fromEntries(['yt-dlp', 'ffmpeg', 'ffprobe', 'deno'].map(name => [name, Boolean(resolve(name))]));
    },
    // names: which tools this step needs (downloads only those that are missing).
    async ensure(onStatus, names = ['yt-dlp', 'ffmpeg', 'deno']) {
      if (names.every(name => resolve(name) || name === 'deno')) return;
      installing ??= install(onStatus, names).finally(() => { installing = null; });
      await installing;
      for (const name of names.filter(n => n !== 'deno')) if (!resolve(name)) throw new Error(name + ' não está disponível');
    },
    // Keep yt-dlp current: YouTube changes often and old versions stop working.
    updateYtDlp() {
      const path = local('yt-dlp');
      if (!existsSync(path)) return;
      const age = Date.now() - statSync(path).mtimeMs;
      if (age < 3 * 24 * 3600e3) return;
      spawn(path, ['-U'], {stdio: 'ignore', windowsHide: true}).on('error', () => {});
    },
  };
}

export function run(command, args, {onLine, timeout = 0} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    const timer = timeout ? setTimeout(() => child.kill(), timeout) : null;
    const lines = (chunk, sink) => {
      const text = chunk.toString();
      if (onLine) for (const line of text.split(/\r?\n|\r/)) if (line.trim()) onLine(line);
      return sink + text;
    };
    child.stdout.on('data', c => { stdout = lines(c, stdout).slice(-200000); });
    child.stderr.on('data', c => { stderr = lines(c, stderr).slice(-20000); });
    child.on('error', reject);
    child.on('close', code => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(Object.assign(new Error(stderr.trim().split('\n').slice(-3).join('\n') || command + ' falhou'), {stderr}));
    });
  });
}
