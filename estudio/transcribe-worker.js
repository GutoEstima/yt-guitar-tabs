// Basic Pitch and the fretboard mapper run here so the page never freezes.
import './worker-shim.js';
import * as tf from '@tensorflow/tfjs';
import {detectNotes, notesToEvents} from './lib/transcribe.js';

self.onmessage = async ({data}) => {
  const progress = (message, value) => self.postMessage({type: 'progress', message, progress: value});
  try {
    try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
    await tf.ready();
    if (tf.getBackend() !== 'webgl') progress('Sem aceleração de vídeo: a detecção vai demorar mais', 0);
    const notes = await detectNotes(data.audio, data.modelUrl, progress);
    if (!notes.length) throw new Error('Nenhuma nota foi detectada no vídeo.');
    progress('Escolhendo cordas e trastes', 1);
    const events = notesToEvents(notes, data.tuning);
    self.postMessage({type: 'done', result: {events, backend: tf.getBackend()}});
  } catch (error) {
    self.postMessage({type: 'error', message: error.message || String(error)});
  }
};
