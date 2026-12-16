// Note detection with Spotify Basic Pitch (TensorFlow.js) followed by the
// fretboard mapper. Expects 22,050 Hz mono audio.
import {BasicPitch, addPitchBendsToNoteEvents, noteFramesToTime, outputToNotesPoly} from '@spotify/basic-pitch';
import {limitSustains, mapGuitar} from './fretboard.js';

export async function detectNotes(audio, modelUrl, progress = () => {}) {
  const basicPitch = new BasicPitch(modelUrl);
  const frames = [], onsets = [], contours = [];
  await basicPitch.evaluateModel(audio, (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); }, p => progress(p));
  // Guitar-friendly settings: shorter minimum length than the default keeps fast runs.
  const events = noteFramesToTime(addPitchBendsToNoteEvents(contours, outputToNotesPoly(frames, onsets, 0.45, 0.3, 7, true, null, null, true)));
  return events.map(e => ({
    start: e.startTimeSeconds, end: e.startTimeSeconds + e.durationSeconds, pitch: e.pitchMidi,
    velocity: Math.max(1, Math.min(127, Math.round(40 + e.amplitude * 87))), strength: Math.min(1, e.amplitude),
  }));
}

export function notesToEvents(notes, tuning, frets = 22) {
  const low = Math.min(...tuning), high = Math.max(...tuning) + frets;
  const playable = notes.filter(n => n.pitch >= low && n.pitch <= high && n.end > n.start);
  const {events} = mapGuitar(playable, tuning, frets);
  limitSustains(events);
  return events;
}
