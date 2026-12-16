// Studio page: download a YouTube video, then import a Guitar Pro file (synced
// automatically) or transcribe with Basic Pitch, and manage the local library.
import * as alphaTab from '@coderline/alphatab';
import {decodeWav} from './lib/dsp.js';
import {defaultTrack, parseGuitarPro, playedNotes, supportedGuitarProName} from './lib/gp.js';
import {asciiTab, buildScore, groupAttacks, guitarProFile, midiFile, STANDARD} from './lib/score.js';
import {limitSustains} from './lib/fretboard.js';

const $ = id => document.getElementById(id);
const money = value => value.toLocaleString('pt-BR', {style: 'currency', currency: 'USD'});
const seconds = value => {
  const total = Math.round(value);
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
};

let video = null; // {videoId, title, artist, duration}
let guitarPro = null; // {bytes, name, parsed}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const data = response.headers.get('content-type')?.includes('json') ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error || 'Erro ' + response.status);
  return data;
}

const putJson = (path, value) => api(path, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(value)});
const putFile = (path, data) => api(path, {method: 'PUT', body: data});

function progressView(root) {
  const bar = root.querySelector('i'), text = root.querySelector('p');
  return {
    show(message, value) {
      root.hidden = false;
      text.textContent = message + (value > 0 && value < 1 ? ' · ' + Math.round(value * 100) + '%' : '');
      bar.style.width = Math.round((value || 0) * 100) + '%';
    },
    hide() { root.hidden = true; },
  };
}

function showError(element, error) {
  element.textContent = error ? (error.message || String(error)) : '';
  element.hidden = !error;
}

async function waitJob(id, progress) {
  for (;;) {
    const job = await api('/api/local/jobs/' + id);
    progress.show(job.message, job.progress);
    if (job.state === 'done') return job.result;
    if (job.state === 'error') throw new Error(job.error);
    await new Promise(resolve => setTimeout(resolve, 700));
  }
}

async function loadAudio(videoId) {
  const response = await fetch('/api/local/videos/' + videoId + '/audio.wav');
  if (!response.ok) throw new Error('Áudio do vídeo indisponível. Baixe o vídeo de novo.');
  return decodeWav(await response.arrayBuffer());
}

function alignInWorker(input, progress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/estudio/sync-worker.js', {type: 'module'});
    worker.onmessage = ({data}) => {
      if (data.type === 'progress') progress.show(data.message, data.progress);
      else { worker.terminate(); data.type === 'done' ? resolve(data.result) : reject(new Error(data.message)); }
    };
    worker.onerror = event => { worker.terminate(); reject(new Error(event.message || 'Falha no alinhamento')); };
    worker.postMessage(input, [input.audio.buffer]);
  });
}

// Write score.json, ASCII, MIDI and (optionally) Guitar Pro, then the metadata.
async function saveSong(id, score, meta, extraFiles = {}) {
  const tuning = meta.tuning || STANDARD;
  await putFile('/api/local/songs/' + id + '/score.json', JSON.stringify(score));
  await putFile('/api/local/songs/' + id + '/tab.txt', asciiTab(score, tuning, meta.capo || 0));
  await putFile('/api/local/songs/' + id + '/performance.mid', midiFile(score, tuning.length));
  for (const [name, data] of Object.entries(extraFiles)) await putFile('/api/local/songs/' + id + '/' + name, data);
  return putJson('/api/local/songs/' + id, meta);
}

// ---------------------------------------------------------------- new song
const videoProgress = progressView($('video-progress'));
const workProgress = progressView($('work-progress'));

$('video-form').addEventListener('submit', async event => {
  event.preventDefault();
  showError($('video-error'));
  $('video-button').disabled = true;
  $('song-setup').hidden = true;
  try {
    const {job} = await api('/api/local/videos', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({url: $('video-url').value})});
    video = await waitJob(job, videoProgress);
    videoProgress.hide();
    $('poster').src = '/api/local/videos/' + video.videoId + '/poster.jpg';
    $('song-title').value = video.title;
    $('song-artist').value = video.artist;
    $('video-duration').textContent = 'Duração do vídeo: ' + seconds(video.duration);
    $('song-setup').hidden = false;
  } catch (error) {
    videoProgress.hide();
    showError($('video-error'), error);
  } finally {
    $('video-button').disabled = false;
  }
});

for (const [tab, panel] of [['tab-gp', 'panel-gp'], ['tab-ai', 'panel-ai']]) {
  $(tab).addEventListener('click', () => {
    for (const [other, otherPanel] of [['tab-gp', 'panel-gp'], ['tab-ai', 'panel-ai']]) {
      $(other).setAttribute('aria-selected', String(other === tab));
      $(otherPanel).hidden = other !== tab;
    }
  });
}

$('gp-file').addEventListener('change', async () => {
  showError($('work-error'));
  $('gp-options').hidden = true;
  const file = $('gp-file').files[0];
  if (!file) return;
  try {
    if (!supportedGuitarProName(file.name)) throw new Error('Use um arquivo .gp3, .gp4 ou .gp5.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseGuitarPro(alphaTab, bytes);
    guitarPro = {bytes, name: file.name, parsed};
    const select = $('gp-track');
    select.replaceChildren(...parsed.tracks.filter(t => !t.percussion).map(t => {
      const option = document.createElement('option');
      option.value = t.index;
      option.textContent = `${t.name} · ${t.strings} cordas · ${t.noteCount.toLocaleString('pt-BR')} notas`;
      return option;
    }));
    select.value = defaultTrack(parsed.tracks);
    if (parsed.title) $('song-title').value = parsed.title;
    if (parsed.artist) $('song-artist').value = parsed.artist;
    $('gp-band').checked = false;
    $('gp-options').hidden = false;
  } catch (error) {
    guitarPro = null;
    showError($('work-error'), new Error('Não consegui ler esse arquivo: ' + error.message));
  }
});

function busy(state) {
  for (const id of ['gp-sync', 'ai-run', 'video-button', 'gp-file']) $(id).disabled = state;
}

$('gp-sync').addEventListener('click', async () => {
  if (!video || !guitarPro) return;
  showError($('work-error'));
  busy(true);
  try {
    const track = Number($('gp-track').value);
    const info = guitarPro.parsed.tracks[track];
    const played = playedNotes(alphaTab, guitarPro.parsed, [track]);
    if (!played.notes.length) throw new Error('Essa faixa não tem notas.');
    const guide = $('gp-band').checked
      ? playedNotes(alphaTab, guitarPro.parsed, guitarPro.parsed.tracks.filter(t => !t.percussion).map(t => t.index)).notes
      : played.notes;
    workProgress.show('Carregando o áudio', 0);
    const {audio, sampleRate} = await loadAudio(video.videoId);
    const aligned = await alignInWorker({audio, rate: sampleRate, notes: played.notes, bars: played.bars, duration: played.duration, guideNotes: guide}, workProgress);
    workProgress.show('Salvando', 1);
    const title = $('song-title').value.trim() || video.title;
    const artist = $('song-artist').value.trim();
    const score = buildScore({
      title, artist, source: 'https://youtu.be/' + video.videoId, duration: video.duration || aligned.notes.at(-1).end,
      tuning: info.tuning, capo: info.capo, events: groupAttacks(aligned.notes), bars: aligned.bars,
    });
    const {id} = await api('/api/local/songs', {method: 'POST'});
    const ext = guitarPro.name.split('.').pop().toLowerCase();
    await saveSong(id, score, {
      title, artist, videoId: video.videoId, kind: 'gp', duration: score.duration, guitarPro: 'original.' + ext,
      tuning: info.tuning, capo: info.capo, track: info.name,
      sync: {quality: aligned.quality.meanCost, snapped: aligned.quality.snapped, attacks: aligned.quality.attacks},
    }, {['original.' + ext]: guitarPro.bytes});
    workProgress.hide();
    location.href = '/?song=' + id;
  } catch (error) {
    workProgress.hide();
    showError($('work-error'), error);
  } finally {
    busy(false);
  }
});

$('ai-run').addEventListener('click', async () => {
  if (!video) return;
  showError($('work-error'));
  busy(true);
  try {
    workProgress.show('Carregando o áudio', 0);
    const {audio, sampleRate} = await loadAudio(video.videoId);
    if (sampleRate !== 22050) throw new Error('Áudio em formato inesperado.');
    workProgress.show('Carregando o detector de notas', 0);
    const {detectNotes, notesToEvents} = await import('./lib/transcribe.js');
    const notes = await detectNotes(audio, '/estudio/model/model.json', p => workProgress.show('Detectando as notas', p));
    if (!notes.length) throw new Error('Nenhuma nota foi detectada no vídeo.');
    workProgress.show('Escolhendo cordas e trastes', 1);
    const events = notesToEvents(notes, STANDARD);
    const title = $('song-title').value.trim() || video.title;
    const artist = $('song-artist').value.trim();
    const duration = video.duration || audio.length / sampleRate;
    const score = buildScore({title, artist, source: 'https://youtu.be/' + video.videoId, duration, tuning: STANDARD, events});
    const {id} = await api('/api/local/songs', {method: 'POST'});
    const gp = guitarProFile(alphaTab, score, STANDARD, 0);
    await saveSong(id, score, {title, artist, videoId: video.videoId, kind: 'transcription', duration, tuning: STANDARD, capo: 0},
      gp ? {'tab.gp': gp} : {});
    workProgress.hide();
    location.href = '/?song=' + id;
  } catch (error) {
    workProgress.hide();
    showError($('work-error'), error);
  } finally {
    busy(false);
  }
});

// ---------------------------------------------------------------- library
function syncLabel(sync) {
  if (!sync) return '';
  const label = sync.quality < 0.2 ? 'boa' : sync.quality < 0.3 ? 'razoável' : 'fraca, confira no player';
  return ' · sincronia ' + label;
}

async function rewriteScore(song, change) {
  const score = await api('/library/' + song.id + '/score.json');
  const next = change(score);
  const files = {};
  if (!song.guitarPro) {
    const gp = guitarProFile(alphaTab, next, song.tuning || STANDARD, song.capo || 0);
    if (gp) files['tab.gp'] = gp;
  }
  await saveSong(song.id, next, song, files);
}

function shiftScore(score, delta) {
  const move = t => Math.max(0, Math.round((t + delta) * 1e4) / 1e4);
  for (const e of score.events) {
    e.time = move(e.time);
    for (const n of e.notes) { n.start = move(n.start); n.end = Math.max(n.start + 0.01, move(n.end)); }
  }
  for (const m of score.measures) { m.start = move(m.start); m.end = Math.max(m.start + 0.01, move(m.end)); }
  for (const s of score.sections) s.start = move(s.start);
  return score;
}

function rebuildFromReview(score, song, notes) {
  const tuning = song.tuning || STANDARD;
  const events = groupAttacks(notes.map(n => ({...n, time: n.start})));
  limitSustains(events);
  return buildScore({title: score.title, artist: score.artist, source: score.source, duration: score.duration, tuning, capo: song.capo || 0, events});
}

function renderSong(song) {
  const row = $('song-row').content.firstElementChild.cloneNode(true);
  const link = row.querySelector('.song-title');
  link.textContent = song.title;
  link.href = row.querySelector('.play').href = '/?song=' + song.id;
  const kind = song.kind === 'gp' ? 'Guitar Pro' + (song.track ? ' (' + song.track + ')' : '') : song.reviewed ? 'Transcrição revisada por IA' : 'Transcrição automática';
  row.querySelector('.song-info').textContent = [song.artist, seconds(song.duration || 0), kind].filter(Boolean).join(' · ') + syncLabel(song.sync);
  const progress = progressView(row.querySelector('.row-progress'));
  const error = row.querySelector('.row-error');
  row.querySelector('.review-open').hidden = song.kind === 'gp';

  row.querySelector('.shift-open').addEventListener('click', () => { row.querySelector('.shift').hidden = !row.querySelector('.shift').hidden; });
  for (const button of row.querySelectorAll('[data-shift]')) {
    button.addEventListener('click', async () => {
      showError(error);
      button.disabled = true;
      try {
        await rewriteScore(song, score => shiftScore(score, Number(button.dataset.shift) / 1000));
        progress.show('Tab movida ' + (Number(button.dataset.shift) > 0 ? '+' : '') + button.dataset.shift + ' ms', 1);
        setTimeout(() => progress.hide(), 1500);
      } catch (e) { showError(error, e); } finally { button.disabled = false; }
    });
  }

  row.querySelector('.review-open').addEventListener('click', async () => {
    const panel = row.querySelector('.review');
    panel.hidden = !panel.hidden;
    if (panel.hidden) return;
    try {
      const estimate = await api('/api/local/songs/' + song.id + '/review');
      const status = await api('/api/local/status');
      row.querySelector('.review-estimate').textContent = (status.openrouter ? '' : 'Salve sua chave do OpenRouter nas configurações primeiro. ')
        + `O GPT-6.3 Astra revisa ${estimate.blocks} trechos de 15 s com áudio e imagens do vídeo. Custo estimado: `
        + `1 passada ${money(estimate.onePass.low)}–${money(estimate.onePass.high)}; 2 passadas ${money(estimate.twoPasses.low)}–${money(estimate.twoPasses.high)}.`;
    } catch (e) { showError(error, e); }
  });
  for (const button of row.querySelectorAll('[data-passes]')) {
    button.addEventListener('click', async () => {
      const passes = Number(button.dataset.passes);
      if (!confirm(`Iniciar a revisão com ${passes} passada${passes > 1 ? 's' : ''}? O custo sai dos seus créditos no OpenRouter.`)) return;
      showError(error);
      for (const b of row.querySelectorAll('button')) b.disabled = true;
      try {
        const {job} = await api('/api/local/songs/' + song.id + '/review', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({passes})});
        const result = await waitJob(job, progress);
        progress.show('Salvando a tab revisada', 1);
        await rewriteScore({...song, reviewed: true}, score => rebuildFromReview(score, song, result.notes));
        progress.hide();
        refreshLibrary();
      } catch (e) { progress.hide(); showError(error, e); } finally { for (const b of row.querySelectorAll('button')) b.disabled = false; }
    });
  }

  row.querySelector('.delete').addEventListener('click', async () => {
    if (!confirm(`Excluir "${song.title}" da biblioteca? Isso não pode ser desfeito.`)) return;
    try { await api('/api/local/songs/' + song.id, {method: 'DELETE'}); refreshLibrary(); } catch (e) { showError(error, e); }
  });
  return row;
}

async function refreshLibrary() {
  const {songs} = await api('/api/local/songs');
  $('library').replaceChildren(...songs.map(renderSong));
  $('library-empty').hidden = songs.length > 0;
}

// ---------------------------------------------------------------- settings
async function refreshStatus() {
  const status = await api('/api/local/status');
  $('key-status').textContent = status.openrouter ? 'Chave salva neste computador.' : 'Nenhuma chave salva.';
  $('data-dir').textContent = 'Seus vídeos e tabs ficam em ' + status.dataDir;
}

$('key-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await api('/api/local/settings', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({openrouterKey: $('key').value})});
    $('key').value = '';
    refreshStatus();
  } catch (error) {
    $('key-status').textContent = error.message;
  }
});

refreshLibrary().catch(error => showError($('video-error'), error));
refreshStatus().catch(() => {});
