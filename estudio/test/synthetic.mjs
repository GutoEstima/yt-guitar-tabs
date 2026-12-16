// Render a score with a known tempo warp and check that alignScore recovers it.
import * as alphaTab from '@coderline/alphatab';
import {playedNotes} from '../lib/gp.js';

const rate = 22050;
const settings = new alphaTab.Settings();
function scoreFromTex(tex) {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, settings);
  return importer.readScore();
}
// A ~70 s exercise with chords, runs and a repeat.
const riff = ['0.6 2.5 2.4 0.3', '3.6 2.5 0.4 0.3', '(0.6 2.5 2.4) (3.6 2.5 0.4)', '5.2 3.1 0.2 1.2'];
const run = [':8 0.1 3.1 5.1 3.1 0.2 1.2 3.2 1.2', ':4 2.3 0.3 2.4 0.4'];
const first = [...riff, ...run];
first[0] = '\\ro :4 ' + first[0];
first[first.length - 1] = '\\rc 2 ' + first[first.length - 1];
const bars = [...first, ...riff, ...riff, ...run, ...run, ':2 (0.1 1.2 0.3 2.4 3.5) (0.1 1.2 0.3 2.4 3.5)'];
const tex = '\\title "Teste" \\tempo 96 ' + bars.join(' | ');
const score = scoreFromTex(tex);
const parsed = {score, settings};
const played = playedNotes(alphaTab, parsed, [0]);


// Render the exercise with a known time warp, optional intro noise and an unscored band.
export function renderCase({offset = 6.3, band = false} = {}) {
  const warp = t => offset + t * 1.07 + 0.6 * Math.sin(t / 6) + (t > 30 ? 1.2 : 0) * Math.min(1, (t - 30) / 2);
  const total = warp(played.duration) + 5;
  const audio = new Float32Array(Math.ceil(total * rate));
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < audio.length; i++) audio[i] = (random() - 0.5) * 0.01;
  // Talking-like noise bursts in the intro.
  for (let t = 0.5; t < offset - 0.5; t += 0.4) {
    const f = 120 + 60 * random();
    for (let i = 0; i < 0.3 * rate; i++) audio[Math.floor(t * rate) + i] += 0.05 * Math.sin(2 * Math.PI * f * i / rate) * (random() + 0.5);
  }
  for (const note of played.notes) {
    const start = Math.floor(warp(note.time) * rate);
    const length = Math.floor(Math.min(2, (warp(note.end) - warp(note.time)) + 0.3) * rate);
    const f = 440 * 2 ** ((note.pitch - 69) / 12);
    const period = Math.max(2, Math.round(rate / f));
    const buf = Float32Array.from({length: period}, () => random() - 0.5);
    for (let i = 0; i < length && start + i < audio.length; i++) {
      const k = i % period;
      const next = buf[(i + 1) % period];
      const v = buf[k];
      buf[k] = 0.996 * 0.5 * (v + next);
      audio[start + i] += 0.25 * v;
    }
  }
  if (band) {
    // Unscored accompaniment: a sine bass and drum-like noise hits every half second.
    for (let t = offset; t < total - 1; t += 0.5) {
      const at = Math.floor(t * rate), f = 55 * 2 ** ((Math.floor(random() * 5) * 2) / 12);
      for (let i = 0; i < 0.45 * rate && at + i < audio.length; i++) audio[at + i] += 0.12 * Math.sin(2 * Math.PI * f * i / rate) * Math.exp(-i / rate / 0.3);
      for (let i = 0; i < 0.05 * rate && at + i < audio.length; i++) audio[at + i] += 0.15 * (random() - 0.5) * Math.exp(-i / rate / 0.01);
    }
  }
  return {audio, rate, played, warp};
}
