// Transcription runs here so the page never freezes. Two modes:
//  - plain: Basic Pitch on the whole mix (fast, best for solo guitar videos)
//  - separate: Demucs isolates the guitars, the stereo splitter (or the role
//    splitter) divides them into parts, and each part is transcribed.
import './worker-shim.js';
import * as tf from '@tensorflow/tfjs';
import {detectNotes, notesToEvents} from './lib/transcribe.js';
import {decodeStereoWav, downsample2} from './lib/dsp.js';
import {createSession, separateStem} from './lib/demucs.js';
import {decodeGaps, gapsOutputs, RATE as GAPS_RATE, resample} from './lib/gaps.js';
import {mergeDetections} from './lib/merge.js';
import {overlapShare, panProfile, partNames, splitByPan, stereoPlan} from './lib/split.js';
import {splitByRole} from './lib/roles.js';

const ORT_URL = '/estudio/ort/ort.webgpu.min.mjs';
let gpuFailed = false;

async function useTensorflow(progress) {
  try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
  await tf.ready();
  if (tf.getBackend() !== 'webgl') progress('Sem aceleração de vídeo: a detecção vai demorar mais', 0);
}

async function loadOrt() {
  const ort = await import(/* webpackIgnore: true */ ORT_URL);
  ort.env.wasm.wasmPaths = '/estudio/ort/';
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  // Laptops with two GPUs default to the weaker integrated one: ask for the dedicated GPU.
  ort.env.webgpu.powerPreference = 'high-performance';
  return ort;
}

// Run one 7.8 s chunk on the GPU to see whether this computer can use it.
async function testGpu(data, progress) {
  if (!navigator.gpu) return {ok: false, reason: 'no-webgpu'};
  const adapter = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
  if (!adapter) return {ok: false, reason: 'no-adapter'};
  const info = adapter.info || {};
  const gpu = [info.vendor, info.architecture, info.description].filter(Boolean).join(' · ') || 'GPU';
  progress('Carregando o separador na placa de vídeo', 0);
  const ort = await loadOrt();
  let session;
  try {
    session = await ort.InferenceSession.create(data.modelUrl, {executionProviders: ['webgpu'], graphOptimizationLevel: 'all'});
  } catch (error) {
    return {ok: false, reason: 'create', gpu, message: error.message || String(error)};
  }
  const input = new Float32Array(2 * 343980);
  for (let i = 0; i < input.length; i++) input[i] = 0.1 * Math.sin(i * 0.01) * Math.sin(i * 0.0003);
  const times = [];
  try {
    for (let run = 0; run < 2; run++) {
      progress('Testando a placa de vídeo', run / 2);
      const t0 = performance.now();
      const out = await session.run({mix: new ort.Tensor('float32', input, [1, 2, 343980])});
      await out.stems.getData?.();
      times.push(performance.now() - t0);
    }
  } catch (error) {
    return {ok: false, reason: 'run', gpu, message: error.message || String(error)};
  } finally {
    try { await session.release(); } catch {}
  }
  return {ok: true, gpu, seconds: times[times.length - 1] / 1000};
}

async function loadStereo(data, progress) {
  progress('Carregando o áudio em estéreo', 0);
  const response = await fetch('/api/local/videos/' + data.videoId + '/stereo.wav');
  if (!response.ok) throw new Error('Não consegui preparar o áudio estéreo do vídeo.');
  const stereo = decodeStereoWav(await response.arrayBuffer());
  if (stereo.sampleRate !== 44100) throw new Error('Áudio estéreo em formato inesperado.');
  return stereo;
}

const mono = (left, right) => {
  const out = new Float32Array(left.length);
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * (left[i] + right[i]);
  return out;
};

// Returns 44.1 kHz mono parts and their names.
async function separateGuitars(data, {left, right}, progress) {
  progress('Carregando o separador de instrumentos', 0);
  const ort = await loadOrt();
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
    return {parts, names: partNames(centers), method: 'stereo'};
  }
  return {parts: [mono(stem.left, stem.right)], names: ['Guitarras'], method: 'none'};
}

// Note detection for one 44.1 kHz part: GAPS when its model is available, else Basic Pitch.
async function detect(data, audio, label, progress) {
  if (data.gapsUrl) {
    detect.session ??= await (async () => {
      const ort = await loadOrt();
      // GAPS stays on the CPU (WebAssembly): it is small, and its recurrent layers gain little on the GPU.
      return {ort, session: await ort.InferenceSession.create(data.gapsUrl, {executionProviders: ['wasm']})};
    })();
    const input = resample(audio, 44100, GAPS_RATE);
    const outputs = await gapsOutputs(detect.session.ort, detect.session.session, input, p => progress(label + ' (GAPS)', p));
    const gaps = decodeGaps(outputs);
    // Basic Pitch covers the stretches GAPS cannot hear (heavy distortion).
    detect.tf ??= await useTensorflow(progress);
    const basic = await detectNotes(downsample2(audio), data.modelUrlBasicPitch, (message, p) => progress(message.startsWith('Detectando') ? label + ' (conferência)' : message, p));
    return mergeDetections(gaps, basic).notes;
  }
  detect.tf ??= await useTensorflow(progress);
  return detectNotes(downsample2(audio), data.modelUrlBasicPitch, (message, p) => progress(message.startsWith('Detectando') ? label : message, p));
}

self.onmessage = async ({data}) => {
  const progress = (message, value) => self.postMessage({type: 'progress', message, progress: value});
  try {
    if (data.mode === 'gpu-test') {
      self.postMessage({type: 'done', result: await testGpu(data, progress)});
      return;
    }
    let parts, names, method = 'none';
    const stereo = await loadStereo(data, progress);
    if (data.separate) ({parts, names, method} = await separateGuitars(data, stereo, progress));
    else { parts = [mono(stereo.left, stereo.right)]; names = ['Guitarra']; }
    let noteSets = [];
    for (const [i, audio] of parts.entries()) {
      const label = parts.length > 1 ? `Detectando as notas (${names[i]})` : 'Detectando as notas';
      noteSets.push(await detect(data, audio, label, progress));
    }
    if (method === 'stereo' && noteSets.length === 2 && overlapShare(noteSets[0], noteSets[1]) > 0.5) {
      // Same guitar on both sides (stereo effect): keep the fuller transcription.
      noteSets = [noteSets[0].length >= noteSets[1].length ? noteSets[0] : noteSets[1]];
      names = ['Guitarras'];
      method = 'none';
    }
    if (data.separate && noteSets.length === 1) {
      const roles = splitByRole(noteSets[0]);
      if (roles) { noteSets = [roles.rhythm, roles.lead]; names = ['Guitarra (região grave)', 'Guitarra (região aguda)']; method = 'role'; }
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
    self.postMessage({type: 'done', result: {tracks, method, detector: data.gapsUrl ? 'gaps' : 'basic-pitch', gpuFailed}});
  } catch (error) {
    self.postMessage({type: 'error', message: error.message || String(error)});
  }
};
