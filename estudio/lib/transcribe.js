// Note detection with Spotify Basic Pitch (TensorFlow.js) followed by the
// fretboard mapper. Expects 22,050 Hz mono audio. Runs inside a Web Worker.
import {BasicPitch, addPitchBendsToNoteEvents, noteFramesToTime, outputToNotesPoly} from '@spotify/basic-pitch';
import {limitSustains, mapGuitar} from './fretboard.js';

const FPS = 22050 / 256; // Basic Pitch output frames per second
const CHUNK = Math.round(10 * FPS);
const OVERLAP = Math.round(2 * FPS);

// Basic Pitch's note decoding (the "melodia trick") rescans the whole song for
// every extra note it finds, which takes minutes on a full song. Decoding in
// 10 s pieces (with 2 s of context on each side) keeps it linear.
export function decodeNotes(frames, onsets, contours, progress = () => {}) {
  const out = [];
  for (let core = 0; core < frames.length; core += CHUNK) {
    const from = Math.max(0, core - OVERLAP), to = Math.min(frames.length, core + CHUNK + OVERLAP);
    const notes = addPitchBendsToNoteEvents(contours.slice(from, to),
      outputToNotesPoly(frames.slice(from, to), onsets.slice(from, to), 0.45, 0.3, 7, true, null, null, true));
    for (const note of notes) {
      const start = note.startFrame + from;
      if (start < core || start >= core + CHUNK) continue;
      out.push({...note, startFrame: start});
    }
    progress(Math.min(1, (core + CHUNK) / frames.length));
  }
  out.sort((a, b) => a.startFrame - b.startFrame || a.pitchMidi - b.pitchMidi);
  return noteFramesToTime(out).map(e => ({
    start: e.startTimeSeconds, end: e.startTimeSeconds + e.durationSeconds, pitch: e.pitchMidi,
    velocity: Math.max(1, Math.min(127, Math.round(40 + e.amplitude * 87))), strength: Math.min(1, e.amplitude),
  }));
}

export async function detectNotes(audio, modelUrl, progress = () => {}) {
  const basicPitch = new BasicPitch(modelUrl);
  const frames = [], onsets = [], contours = [];
  const append = (target, rows) => { for (const row of rows) target.push(row); };
  await basicPitch.evaluateModel(audio, (f, o, c) => { append(frames, f); append(onsets, o); append(contours, c); },
    p => progress('Detectando as notas', p));
  return decodeNotes(frames, onsets, contours, p => progress('Organizando as notas', p));
}

export function notesToEvents(notes, tuning, frets = 22) {
  const low = Math.min(...tuning), high = Math.max(...tuning) + frets;
  const playable = notes.filter(n => n.pitch >= low && n.pitch <= high && n.end > n.start);
  const {events} = mapGuitar(playable, tuning, frets);
  limitSustains(events);
  return events;
}
