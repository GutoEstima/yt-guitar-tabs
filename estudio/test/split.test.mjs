import test from 'node:test';
import assert from 'node:assert/strict';
import {overlapShare, panProfile, splitByPan, stereoPlan, partNames} from '../lib/split.js';
import {splitByRole} from '../lib/roles.js';
import {downsample2} from '../lib/dsp.js';

const rate = 44100;
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

function pluck(out, at, pitch, seconds, gain) {
  const f = 440 * 2 ** ((pitch - 69) / 12), period = Math.max(2, Math.round(rate / f));
  const buf = Float32Array.from({length: period}, () => random() - 0.5);
  const start = Math.floor(at * rate);
  for (let i = 0; i < seconds * rate && start + i < out.length; i++) {
    const k = i % period, v = buf[k];
    buf[k] = 0.996 * 0.5 * (v + buf[(i + 1) % period]);
    out[start + i] += gain * v;
  }
}

function render() {
  const length = 12 * rate;
  const rhythm = new Float32Array(length), lead = new Float32Array(length);
  for (let t = 0; t < 11; t += 0.5) for (const p of [40, 47, 52, 55]) pluck(rhythm, t + 0.01 * (p - 40) / 3, p, 0.5, 0.2);
  for (let t = 0.25; t < 11; t += 0.25) pluck(lead, t, 64 + Math.floor(random() * 12), 0.25, 0.3);
  // Rhythm 80% left, lead 80% right, plus a centred bass.
  const left = new Float32Array(length), right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const bass = 0.1 * Math.sin(2 * Math.PI * 55 * i / rate);
    left[i] = 0.9 * rhythm[i] + 0.1 * lead[i] + bass;
    right[i] = 0.1 * rhythm[i] + 0.9 * lead[i] + bass;
  }
  return {left, right, rhythm, lead};
}

function correlation(a, b) {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return ab / Math.sqrt(aa * bb);
}

test('finds two panned guitars and separates them', () => {
  const {left, right, rhythm, lead} = render();
  const centers = stereoPlan(panProfile(left, right, rate));
  assert.ok(centers, 'should detect two guitars');
  assert.ok(centers[0] < -0.4 && centers[1] > 0.4, String(centers));
  assert.deepEqual(partNames(centers), ['Guitarra 1 (esquerda)', 'Guitarra 2 (direita)']);
  const [a, b] = splitByPan(left, right, rate, centers);
  // The centred bass stays in both outputs (Demucs removes it in the app), so
  // compare each output with its own guitar versus the other one.
  const mono = left.map((v, i) => (v + right[i]) / 2);
  assert.ok(correlation(a, rhythm) > 1.5 * correlation(mono, rhythm));
  assert.ok(correlation(b, lead) > 1.5 * correlation(mono, lead));
  assert.ok(correlation(a, rhythm) > 8 * Math.abs(correlation(a, lead)));
  assert.ok(correlation(b, lead) > 8 * Math.abs(correlation(b, rhythm)));
});

test('does not split a centred mono guitar', () => {
  const {rhythm} = render();
  assert.equal(stereoPlan(panProfile(rhythm, rhythm, rate)), null);
});

test('splits chords from a lead line by role', () => {
  const notes = [];
  for (let t = 0; t < 20; t += 1) for (const p of [40, 47, 52, 55]) notes.push({start: t, end: t + 1, pitch: p});
  for (let t = 0.5; t < 20; t += 0.5) notes.push({start: t + 0.1, end: t + 0.4, pitch: 64 + (t * 2) % 7});
  const parts = splitByRole(notes);
  assert.ok(parts);
  assert.ok(parts.lead.every(n => n.pitch >= 64));
  assert.equal(parts.rhythm.length, 80);
  assert.equal(splitByRole(notes.filter(n => n.pitch < 60)), null);
});

test('halves the sample rate', () => {
  const tone = Float32Array.from({length: 4410}, (_, i) => Math.sin(2 * Math.PI * 440 * i / rate));
  const out = downsample2(tone);
  assert.equal(out.length, 2205);
  assert.ok(Math.abs(Math.max(...out.slice(100, 2000)) - 1) < 0.05);
});

test('flags a guitar transcribed twice', () => {
  const a = [{pitch: 60, start: 1}, {pitch: 62, start: 2}, {pitch: 64, start: 3}];
  assert.equal(overlapShare(a, a.map(n => ({...n, start: n.start + 0.02}))), 1);
  assert.equal(overlapShare(a, [{pitch: 70, start: 1}]), 0);
});
