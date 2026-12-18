// Transcription runs here so the page never freezes. Two modes:
//  - plain: Basic Pitch on the whole mix (fast, best for solo guitar videos)
//  - separate: Demucs isolates the guitars, the stereo splitter (or the role
//    splitter) divides them into parts, and each part is transcribed.
import './worker-shim.js';
import * as tf from '@tensorflow/tfjs';
import {detectNotes, notesToEvents} from './lib/transcribe.js';
import {decodeStereoWav, downsample2} from './lib/dsp.js';
import {createSession, separateStem} from './lib/demucs.js';
import {overlapShare, panProfile, partNames, splitByPan, stereoPlan} from './lib/split.js';
import {splitByRole} from './lib/roles.js';

const ORT_URL = '/estudio/ort/ort.webgpu.min.mjs';
let gpuFailed = false;

async function useTensorflow(progress) {
  try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
  await tf.ready();
  if (tf.getBackend() !== 'webgl') progress('Sem aceleração de vídeo: a detecção vai demorar mais', 0);
}

async function separateGuitars(data, progress) {
  progress('Carregando o áudio em estéreo', 0);
  const response = await fetch('/api/local/videos/' + data.videoId + '/stereo.wav');
  if (!response.ok) throw new Error('Não consegui preparar o áudio estéreo do vídeo.');
  const {left, right, sampleRate} = decodeStereoWav(await response.arrayBuffer());
  if (sampleRate !== 44100) throw new Error('Áudio estéreo em formato inesperado.');
  progress('Carregando o separador de instrumentos', 0);
  const ort = await import(/* webpackIgnore: true */ ORT_URL);
  ort.env.wasm.wasmPaths = '/estudio/ort/';
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  // A failed GPU start is expected on some computers: say so plainly and go on with the CPU.
  let {session, provider} = await createSession(ort, data.modelUrl,
    () => progress('Placa de vídeo indisponível; carregando o separador no processador (mais lento)', 0), {allowGpu: !data.avoidGpu});
  let label = provider === 'webgpu' ? 'Separando as guitarras do resto da banda' : 'Separando as guitarras do resto da banda (sem GPU, mais lento)';
  // A weak or busy GPU can be lost mid-run ("Device is lost"); continue on the CPU.
  const recover = provider === 'webgpu' ? async error => {
    console.warn('WebGPU falhou, continuando sem GPU', error);
    try { await session.release?.(); } catch {}
    ({session} = await createSession(ort, data.modelUrl, () => {}, {allowGpu: false}));
    gpuFailed = true;
    label = 'A placa de vídeo falhou; continuando sem GPU (mais lento)';
    return session;
  } : null;
  const stem = await separateStem(ort, session, left, right, 'guitar', p => progress(label, p), recover);
  try { await stem.session.release?.(); } catch {}
  progress('Procurando as guitarras no estéreo', 1);
  const centers = stereoPlan(panProfile(stem.left, stem.right, 44100));
  if (centers) {
    const parts = splitByPan(stem.left, stem.right, 44100, centers, p => progress('Separando uma guitarra da outra', p));
    return {parts: parts.map(downsample2), names: partNames(centers), method: 'stereo'};
  }
  const mono = new Float32Array(stem.left.length);
  for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (stem.left[i] + stem.right[i]);
  return {parts: [downsample2(mono)], names: ['Guitarras'], method: 'none'};
}

self.onmessage = async ({data}) => {
  const progress = (message, value) => self.postMessage({type: 'progress', message, progress: value});
  try {
    let parts, names, method = 'none';
    if (data.separate) ({parts, names, method} = await separateGuitars(data, progress));
    else { parts = [data.audio]; names = ['Guitarra']; }
    await useTensorflow(progress);
    let noteSets = [];
    for (const [i, audio] of parts.entries()) {
      const label = parts.length > 1 ? `Detectando as notas (${names[i]})` : 'Detectando as notas';
      noteSets.push(await detectNotes(audio, data.modelUrlBasicPitch, (message, p) => progress(message.startsWith('Detectando') ? label : message, p)));
    }
    if (method === 'stereo' && noteSets.length === 2 && overlapShare(noteSets[0], noteSets[1]) > 0.5) {
      // Same guitar on both sides (stereo effect): keep the fuller transcription.
      noteSets = [noteSets[0].length >= noteSets[1].length ? noteSets[0] : noteSets[1]];
      names = ['Guitarras'];
      method = 'none';
    }
    if (data.separate && noteSets.length === 1) {
      const roles = splitByRole(noteSets[0]);
      if (roles) { noteSets = [roles.rhythm, roles.lead]; names = ['Guitarra base', 'Guitarra solo']; method = 'role'; }
    }
    // Drop parts that came out almost empty (bleed from another instrument).
    const total = noteSets.reduce((sum, set) => sum + set.length, 0);
    const keep = noteSets.map((set, i) => ({set, name: names[i]})).filter(p => p.set.length >= Math.max(8, total * 0.05));
    if (!keep.length) throw new Error('Nenhuma nota de guitarra foi detectada no vídeo.');
    if (keep.length > 1) {
      // Safety net when the split guesses wrong: every guitar note in one track.
      const all = [];
      for (const n of keep.flatMap(p => p.set).sort((a, b) => a.start - b.start)) {
        if (!all.slice(-12).some(m => m.pitch === n.pitch && Math.abs(m.start - n.start) < 0.03)) all.push(n);
      }
      keep.push({set: all, name: 'Todas as guitarras'});
    }
    progress('Escolhendo cordas e trastes', 1);
    const tracks = keep.map(p => ({name: p.name, events: notesToEvents(p.set, data.tuning)}));
    self.postMessage({type: 'done', result: {tracks, method, backend: tf.getBackend(), gpuFailed}});
  } catch (error) {
    self.postMessage({type: 'error', message: error.message || String(error)});
  }
};
