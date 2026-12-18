// Local server for the desktop build: serves the player and the studio, keeps the
// song library on disk and downloads videos with yt-dlp. Runs under Node or Bun.
import {createServer} from 'node:http';
import {createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {createHash, randomBytes} from 'node:crypto';
import {extname, join} from 'node:path';
import {createTools, run} from './tools.js';
import {reviewWithOpenRouter, reviewEstimate} from './review.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8', '.mid': 'audio/midi',
  '.gp': 'application/octet-stream', '.gp3': 'application/octet-stream', '.gp4': 'application/octet-stream',
  '.gp5': 'application/octet-stream', '.bin': 'application/octet-stream', '.webmanifest': 'application/manifest+json',
};
const SONG_ID = /^[A-Za-z0-9_-]{6,40}$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const SONG_FILES = /^(score\.json|tab\.txt|performance\.mid|tab\.gp|original\.gp[345]|decisions\.json)$/;
const TRACK_DIR = /^t(\d|1[0-5])$/;
// Models the studio runs in the browser. Demucs 6s (stems incl. guitar), pinned by
// digest; GAPS guitar transcription, converted to ONNX by the "Modelos" workflow and
// published on this fork's "modelos" release (digest file next to it).
const RELEASE = 'https://github.com/GutoEstima/yt-guitar-tabs/releases/download/modelos/';
const MODELS = {
  demucs: {
    file: 'htdemucs_6s.onnx', label: 'o separador de instrumentos',
    url: 'https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/main/htdemucs_6s.onnx',
    sha256: 'a3f5050696cda4b2344d465123acb21ee699dad7d0634dba1d282497a04ac86a', size: 284797240, minSize: 50e6,
  },
  gaps: {
    file: 'gaps.onnx', label: 'o detector de notas de guitarra (GAPS)',
    url: RELEASE + 'gaps.onnx', sha256Url: RELEASE + 'gaps.onnx.sha256', size: 98684848, minSize: 50e6,
  },
};

export function youtubeId(text) {
  const value = String(text || '').trim();
  if (VIDEO_ID.test(value)) return value;
  try {
    const url = new URL(value.startsWith('http') ? value : 'https://' + value);
    const host = url.hostname.replace(/^www\.|^m\.|^music\./, '');
    let id = null;
    if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      id = url.searchParams.get('v') || url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/)?.[1];
    }
    return VIDEO_ID.test(id || '') ? id : null;
  } catch {
    return null;
  }
}

function json(res, status, data) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(data));
}

async function body(req, limit = 64 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Arquivo grande demais'), {status: 413});
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendFile(req, res, path, type) {
  const size = statSync(path).size;
  const headers = {'Content-Type': type || TYPES[extname(path).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache'};
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start); end = Math.min(end, size - 1);
    if (start > end) { res.writeHead(416, {'Content-Range': 'bytes */' + size}); return res.end(); }
    res.writeHead(206, {...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1});
    if (req.method === 'HEAD') return res.end();
    return createReadStream(path, {start, end}).pipe(res);
  }
  res.writeHead(200, {...headers, 'Content-Length': size});
  if (req.method === 'HEAD') return res.end();
  createReadStream(path).pipe(res);
}

export function createDesktopServer({dataDir, readAsset, port = 4188, log = console.log}) {
  const songsDir = join(dataDir, 'songs');
  const videosDir = join(dataDir, 'videos');
  const configPath = join(dataDir, 'config.json');
  const modelsDir = join(dataDir, 'models');
  for (const dir of [songsDir, videosDir, modelsDir]) mkdirSync(dir, {recursive: true});

  async function downloadModel(name, update) {
    const model = MODELS[name];
    const target = join(modelsDir, model.file);
    if (existsSync(target)) return {ready: true};
    const label = 'Baixando ' + model.label + ' (só na primeira vez)';
    update(label, 0);
    let expected = model.sha256;
    if (!expected && model.sha256Url) {
      const digest = await fetch(model.sha256Url, {redirect: 'follow'});
      if (digest.ok) expected = (await digest.text()).trim().slice(0, 64);
    }
    const response = await fetch(model.url, {redirect: 'follow'});
    if (!response.ok || !response.body) throw new Error(`Não consegui baixar ${model.label} (${response.status}). Escolha o arquivo ${model.file} manualmente.`);
    const total = Number(response.headers.get('content-length')) || model.size;
    const temp = target + '.part';
    const out = createWriteStream(temp);
    const hash = createHash('sha256');
    let received = 0;
    try {
      for await (const chunk of response.body) {
        received += chunk.length;
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
        update(label, received / total);
      }
      await new Promise((resolve, reject) => out.end(error => error ? reject(error) : resolve()));
    } catch (error) {
      out.destroy();
      rmSync(temp, {force: true});
      throw error;
    }
    if (expected && hash.digest('hex') !== expected) {
      rmSync(temp, {force: true});
      throw new Error(`${model.file} veio diferente do esperado. Escolha o arquivo manualmente.`);
    }
    renameSync(temp, target);
    return {ready: true};
  }

  const tools = createTools(join(dataDir, 'bin'));
  tools.updateYtDlp();
  const jobs = new Map();
  const origin = 'http://localhost:' + port;

  const config = () => { try { return JSON.parse(readFileSync(configPath, 'utf8')); } catch { return {}; } };
  const saveConfig = value => writeFileSync(configPath, JSON.stringify(value, null, 2));

  function readMeta(id) {
    try { return JSON.parse(readFileSync(join(songsDir, id, 'meta.json'), 'utf8')); } catch { return null; }
  }
  function writeMeta(id, meta) {
    const dir = join(songsDir, id);
    mkdirSync(dir, {recursive: true});
    writeFileSync(join(dir, 'meta.json.tmp'), JSON.stringify(meta, null, 2));
    renameSync(join(dir, 'meta.json.tmp'), join(dir, 'meta.json'));
  }
  function songs() {
    return readdirSync(songsDir).filter(id => SONG_ID.test(id)).map(id => ({id, ...readMeta(id)}))
      .filter(song => song.title && existsSync(join(songsDir, song.id, 'score.json')))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }
  function catalogEntry(song) {
    const base = '/library/' + song.id;
    const files = {'tab.txt': 'tab.txt', 'performance.mid': 'performance.mid'};
    const gp = song.guitarPro || (existsSync(join(songsDir, song.id, 'tab.gp')) ? 'tab.gp' : null);
    if (gp) files['tab.gp5'] = gp;
    const entry = {id: song.id, title: song.title, artist: song.artist || '', data: base, video: base + '/performance.mp4',
      poster: base + '/poster.jpg', downloads: base, files, durationSeconds: song.duration, local: true};
    if (Array.isArray(song.tracks) && song.tracks.length > 1) {
      entry.tracks = song.tracks.map((name, i) => {
        const data = base + '/t' + i;
        const trackFiles = {'tab.txt': 'tab.txt', 'performance.mid': 'performance.mid'};
        if (existsSync(join(songsDir, song.id, 't' + i, 'tab.gp'))) trackFiles['tab.gp5'] = 'tab.gp';
        return {name: String(name), data, files: trackFiles};
      });
    }
    return entry;
  }
  function videoPath(videoId, name) {
    return join(videosDir, videoId, name);
  }

  function startJob(kind, work) {
    const id = randomBytes(8).toString('hex');
    const job = {id, kind, state: 'running', message: 'Começando', progress: 0, result: null, error: null};
    jobs.set(id, job);
    const update = (message, progress) => { job.message = message; if (progress !== undefined) job.progress = Math.max(0, Math.min(1, progress)); };
    work(update, job).then(result => { job.state = 'done'; job.result = result; job.progress = 1; job.message = 'Pronto'; },
      error => { job.state = 'error'; job.error = error.message || String(error); log('Erro:', job.error); });
    return job;
  }

  async function fetchVideo(videoId, update) {
    const dir = join(videosDir, videoId);
    const done = ['performance.mp4', 'poster.jpg', 'audio.wav', 'info.json'].every(name => existsSync(join(dir, name)));
    if (done) return JSON.parse(readFileSync(join(dir, 'info.json'), 'utf8'));
    await tools.ensure(update);
    mkdirSync(dir, {recursive: true});
    const temp = join(dir, 'download');
    rmSync(temp, {recursive: true, force: true});
    mkdirSync(temp);
    const ffmpeg = tools.resolve('ffmpeg');
    const args = ['--ignore-config', '--no-playlist', '--no-cache-dir', '--newline', '--no-part',
      '--ffmpeg-location', ffmpeg, '-f', 'bv[height<=720][vcodec^=avc1]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv[height<=720]+ba/b',
      '--merge-output-format', 'mp4', '--write-info-json', '-o', join(temp, 'source.%(ext)s')];
    const deno = tools.resolve('deno');
    if (deno) args.push('--js-runtimes', 'deno:' + deno);
    args.push('https://www.youtube.com/watch?v=' + videoId);
    update('Baixando o vídeo do YouTube', 0);
    try {
      await run(tools.resolve('yt-dlp'), args, {onLine(line) {
        const m = /\[download\]\s+([\d.]+)%/.exec(line);
        if (m) update('Baixando o vídeo do YouTube', Number(m[1]) / 100);
      }});
    } catch (error) {
      throw new Error('O yt-dlp não conseguiu baixar este vídeo. ' + error.message.split('\n').pop());
    }
    const source = readdirSync(temp).find(name => /^source\.(mp4|mkv|webm|mov)$/.test(name));
    if (!source) throw new Error('O download terminou sem arquivo de vídeo.');
    const infoFile = readdirSync(temp).find(name => name.endsWith('.info.json'));
    const info = infoFile ? JSON.parse(readFileSync(join(temp, infoFile), 'utf8')) : {};
    update('Preparando o vídeo', 0.2);
    const sourcePath = join(temp, source);
    const ready = source.endsWith('.mp4') && /^avc1/.test(info.vcodec || '') && /^mp4a/.test(info.acodec || 'mp4a');
    const codec = ready ? ['-c', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k'];
    await run(ffmpeg, ['-v', 'error', '-y', '-i', sourcePath, '-map', '0:v:0', '-map', '0:a:0', ...codec, '-movflags', '+faststart', join(temp, 'performance.mp4')]);
    update('Extraindo o áudio', 0.7);
    await run(ffmpeg, ['-v', 'error', '-y', '-i', join(temp, 'performance.mp4'), '-vn', '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le', join(temp, 'audio.wav')]);
    const duration = Number(info.duration) || 0;
    await run(ffmpeg, ['-v', 'error', '-y', '-ss', String(Math.min(5, duration / 3 || 1)), '-i', join(temp, 'performance.mp4'), '-frames:v', '1', '-q:v', '3', join(temp, 'poster.jpg')]);
    const meta = {videoId, title: info.track || info.title || videoId, artist: info.artist || info.uploader || info.channel || '', duration};
    for (const name of ['performance.mp4', 'audio.wav', 'poster.jpg']) renameSync(join(temp, name), join(dir, name));
    writeFileSync(join(dir, 'info.json'), JSON.stringify(meta, null, 2));
    rmSync(temp, {recursive: true, force: true});
    return meta;
  }

  async function api(req, res, url) {
    const {pathname} = url;
    const parts = pathname.split('/').filter(Boolean); // api, local, ...
    if (pathname === '/api/local/status' && req.method === 'GET') {
      return json(res, 200, {tools: tools.status(), openrouter: Boolean(config().openrouterKey), dataDir});
    }
    if (pathname === '/api/local/settings' && req.method === 'POST') {
      const input = JSON.parse((await body(req, 1e5)).toString() || '{}');
      const next = config();
      if (typeof input.openrouterKey === 'string') {
        const key = input.openrouterKey.trim();
        if (key && !/^sk-or-[A-Za-z0-9_-]{10,}$/.test(key)) return json(res, 400, {error: 'Chave do OpenRouter inválida.'});
        if (key) next.openrouterKey = key; else delete next.openrouterKey;
      }
      saveConfig(next);
      return json(res, 200, {openrouter: Boolean(next.openrouterKey)});
    }
    if (pathname === '/api/local/videos' && req.method === 'POST') {
      const input = JSON.parse((await body(req, 1e5)).toString() || '{}');
      const videoId = youtubeId(input.url);
      if (!videoId) return json(res, 400, {error: 'Link do YouTube inválido.'});
      const job = startJob('video', update => fetchVideo(videoId, update));
      return json(res, 202, {job: job.id, videoId});
    }
    if (parts[2] === 'videos' && VIDEO_ID.test(parts[3] || '') && parts[4] === 'stereo.wav' && req.method === 'GET') {
      // 44.1 kHz stereo for Demucs, made on first use (older downloads have only mono).
      const source = videoPath(parts[3], 'performance.mp4');
      if (!existsSync(source)) return json(res, 404, {error: 'not_found'});
      const path = videoPath(parts[3], 'stereo.wav');
      if (!existsSync(path)) {
        await tools.ensure(null, ['ffmpeg']);
        await run(tools.resolve('ffmpeg'), ['-v', 'error', '-y', '-i', source, '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', path + '.tmp.wav']);
        renameSync(path + '.tmp.wav', path);
      }
      return sendFile(req, res, path);
    }
    const modelMatch = /^\/api\/local\/models\/(demucs|gaps)(\.onnx)?$/.exec(pathname);
    if (modelMatch) {
      const model = MODELS[modelMatch[1]];
      const path = join(modelsDir, model.file);
      if (modelMatch[2] && req.method === 'GET') {
        return existsSync(path) ? sendFile(req, res, path, 'application/octet-stream') : json(res, 404, {error: 'not_found'});
      }
      if (req.method === 'GET') return json(res, 200, {ready: existsSync(path), url: '/api/local/models/' + modelMatch[1] + '.onnx', file: model.file});
      if (req.method === 'POST') {
        const job = startJob('model', update => downloadModel(modelMatch[1], update));
        return json(res, 202, {job: job.id});
      }
      if (req.method === 'PUT') {
        // The user picked a model file they downloaded themselves.
        const temp = join(modelsDir, model.file + '.upload');
        const hash = createHash('sha256');
        let size = 0;
        const out = createWriteStream(temp);
        try {
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 600e6) throw Object.assign(new Error('Arquivo grande demais'), {status: 413});
            hash.update(chunk);
            if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
          }
          await new Promise((resolve, reject) => out.end(error => error ? reject(error) : resolve()));
        } catch (error) {
          out.destroy();
          rmSync(temp, {force: true});
          throw error;
        }
        if (size < model.minSize) { rmSync(temp, {force: true}); return json(res, 400, {error: `Esse arquivo não parece ${model.file}.`}); }
        renameSync(temp, path);
        return json(res, 200, {ready: true, verified: model.sha256 ? hash.digest('hex') === model.sha256 : null});
      }
    }
    if (parts[2] === 'videos' && VIDEO_ID.test(parts[3] || '') && parts.length === 5 && req.method === 'GET') {
      const name = parts[4];
      if (!['audio.wav', 'performance.mp4', 'poster.jpg', 'info.json'].includes(name)) return json(res, 404, {error: 'not_found'});
      const path = videoPath(parts[3], name);
      if (!existsSync(path)) return json(res, 404, {error: 'not_found'});
      return sendFile(req, res, path);
    }
    if (parts[2] === 'jobs' && parts[3] && req.method === 'GET') {
      const job = jobs.get(parts[3]);
      return job ? json(res, 200, job) : json(res, 404, {error: 'Tarefa não encontrada.'});
    }
    if (pathname === '/api/local/songs' && req.method === 'GET') return json(res, 200, {songs: songs()});
    if (pathname === '/api/local/songs' && req.method === 'POST') {
      const id = randomBytes(6).toString('base64url');
      return json(res, 201, {id});
    }
    if (parts[2] === 'songs' && SONG_ID.test(parts[3] || '')) {
      const id = parts[3];
      const dir = join(songsDir, id);
      if (parts.length === 4 && req.method === 'DELETE') {
        rmSync(dir, {recursive: true, force: true});
        return json(res, 200, {deleted: true});
      }
      if (parts.length === 4 && req.method === 'PUT') {
        const input = JSON.parse((await body(req, 1e6)).toString());
        if (!VIDEO_ID.test(input.videoId || '') || !existsSync(videoPath(input.videoId, 'performance.mp4'))) return json(res, 400, {error: 'Vídeo não baixado.'});
        if (!existsSync(join(dir, 'score.json'))) return json(res, 400, {error: 'Envie a tab antes.'});
        const previous = readMeta(id) || {createdAt: Date.now()};
        if (input.tracks !== undefined && !(Array.isArray(input.tracks) && input.tracks.length <= 16 && input.tracks.every(t => typeof t === 'string' && t.length <= 80))) {
          return json(res, 400, {error: 'Faixas inválidas.'});
        }
        const meta = {...previous, ...pick(input, ['title', 'artist', 'videoId', 'kind', 'duration', 'guitarPro', 'sync', 'tuning', 'capo', 'track', 'reviewed', 'tracks', 'separated', 'detector']), updatedAt: Date.now()};
        writeMeta(id, meta);
        return json(res, 200, {song: {id, ...meta}});
      }
      if (parts.length === 6 && req.method === 'PUT' && TRACK_DIR.test(parts[4]) && SONG_FILES.test(parts[5])) {
        const trackDir = join(dir, parts[4]);
        mkdirSync(trackDir, {recursive: true});
        const data = await body(req);
        writeFileSync(join(trackDir, parts[5] + '.tmp'), data);
        renameSync(join(trackDir, parts[5] + '.tmp'), join(trackDir, parts[5]));
        return json(res, 200, {saved: parts[4] + '/' + parts[5]});
      }
      if (parts.length === 5 && req.method === 'PUT' && SONG_FILES.test(parts[4])) {
        mkdirSync(dir, {recursive: true});
        const data = await body(req);
        writeFileSync(join(dir, parts[4] + '.tmp'), data);
        renameSync(join(dir, parts[4] + '.tmp'), join(dir, parts[4]));
        return json(res, 200, {saved: parts[4]});
      }
      if (parts[4] === 'review' && req.method === 'GET') {
        const meta = readMeta(id);
        if (!meta) return json(res, 404, {error: 'Música não encontrada.'});
        return json(res, 200, reviewEstimate(meta.duration));
      }
      if (parts[4] === 'review' && req.method === 'POST') {
        const key = config().openrouterKey;
        if (!key) return json(res, 400, {error: 'Salve sua chave do OpenRouter nas configurações.'});
        const meta = readMeta(id);
        if (!meta) return json(res, 404, {error: 'Música não encontrada.'});
        const input = JSON.parse((await body(req, 1e5)).toString() || '{}');
        const passes = input.passes === 2 ? 2 : 1;
        const job = startJob('review', async update => {
          await tools.ensure(update, ['ffmpeg']);
          return reviewWithOpenRouter({
            key, passes, update, ffmpeg: tools.resolve('ffmpeg'), video: videoPath(meta.videoId, 'performance.mp4'),
            score: JSON.parse(readFileSync(join(dir, 'score.json'), 'utf8')), workDir: join(dir, 'review'), tuning: meta.tuning,
            duration: meta.duration,
          });
        });
        return json(res, 202, {job: job.id});
      }
    }
    return json(res, 404, {error: 'not_found'});
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Only answer the local browser, never another site via DNS rebinding.
    const host = (req.headers.host || '').toLowerCase();
    if (host !== 'localhost:' + port && host !== '127.0.0.1:' + port) return json(res, 421, {error: 'unknown_host'});
    if (!['GET', 'HEAD'].includes(req.method)) {
      const from = req.headers.origin;
      if (from && from !== origin && from !== 'http://127.0.0.1:' + port) return json(res, 403, {error: 'origin'});
    }
    const url = new URL(req.url, origin);
    const {pathname} = url;
    try {
      if (pathname.startsWith('/api/local/')) return await api(req, res, url);
      // Stubs for hosted-account features of the original player.
      if (pathname === '/api/saved') return json(res, 200, {signedIn: false, shares: []});
      if (pathname === '/api/library') return json(res, 200, {scope: 'signed-out', jobs: []});
      if (pathname === '/api/connection') return json(res, 200, {connected: false});
      if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) return json(res, 404, {error: 'Indisponível no app local.'});
      if (pathname === '/data/songs.json') {
        const builtIn = JSON.parse(readAsset('/data/songs.json').toString());
        return json(res, 200, [...songs().map(catalogEntry), ...builtIn]);
      }
      if (pathname.startsWith('/library/')) {
        const segments = pathname.split('/');
        const id = segments[2];
        const track = segments.length === 5 && TRACK_DIR.test(segments[3]) ? segments[3] : null;
        const name = track ? segments[4] : segments.length === 4 ? segments[3] : null;
        const meta = SONG_ID.test(id || '') && readMeta(id);
        if (!meta || !name) return json(res, 404, {error: 'not_found'});
        let path = null;
        if (['performance.mp4', 'poster.jpg'].includes(name)) path = videoPath(meta.videoId, name);
        else if (SONG_FILES.test(name) || name === 'generation-cost.json') path = track ? join(songsDir, id, track, name) : join(songsDir, id, name);
        if (name === 'decisions.json' && !existsSync(path)) {
          // The player shows this note instead of per-attack video checks.
          const notice = meta.kind === 'gp' ? 'Tab importada de um arquivo Guitar Pro e sincronizada automaticamente com o vídeo.'
            : meta.separated ? `Guitarras separadas automaticamente (Demucs) e transcritas pelo ${meta.detector === 'gaps' ? 'GAPS' : 'Basic Pitch'}. Confira os trechos difíceis.`
            : meta.detector === 'gaps' ? 'Transcrição automática do GAPS (modelo treinado com guitarra). Confira os trechos difíceis.'
            : meta.reviewed ? 'Transcrição do Basic Pitch revisada pelo GPT-6.3 Astra.' : 'Transcrição automática do Basic Pitch. Confira os trechos difíceis.';
          return json(res, 200, {results: [], primaryReviewEnabled: false, notice});
        }
        if (!path || !existsSync(path)) return json(res, 404, {error: 'not_found'});
        return sendFile(req, res, path);
      }
      if (pathname === '/' && url.searchParams.size === 0 && !songs().length) {
        res.writeHead(302, {Location: '/estudio/'});
        return res.end();
      }
      if (pathname.startsWith('/estudio/')) {
        // Cross-origin isolation lets onnxruntime use WebAssembly threads.
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      }
      let asset = pathname.endsWith('/') ? pathname + 'index.html' : pathname;
      let data = readAsset(asset);
      if (!data && !extname(asset)) { asset += '/index.html'; data = readAsset(asset); }
      if (!data) return json(res, 404, {error: 'not_found'});
      res.writeHead(200, {'Content-Type': TYPES[extname(asset).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': data.length});
      return res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      log('Erro em', pathname, error);
      if (!res.headersSent) json(res, error.status || 500, {error: error.message || 'Erro interno'});
      else res.end();
    }
  }

  const server = createServer((req, res) => { handle(req, res); });
  return {server, listen: () => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(origin));
  })};
}

function pick(object, keys) {
  return Object.fromEntries(keys.filter(k => object[k] !== undefined).map(k => [k, object[k]]));
}
