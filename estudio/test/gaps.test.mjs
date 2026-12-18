import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeGaps, resample} from '../lib/gaps.js';

// Same synthetic curves as the reference run of piano_transcription_inference's
// RegressionPostProcessor (onset/offset 0.3, frame 0.1), whose output is pinned below.
function curves() {
  const F = 400, C = 88;
  const make = () => new Float32Array(F * C);
  const onset = make(), offset = make(), frame = make(), velocity = make();
  const notes = [[64, 20, 40], [66, 70, 25], [64, 100, 120], [71, 130, 30], [74, 131, 200], [40, 250, 60]];
  notes.forEach(([pitch, start, length], k) => {
    const c = pitch - 21;
    for (let i = -6; i <= 6; i++) {
      const a = (start + i) * C + c, b = (start + length + i) * C + c;
      onset[a] = Math.max(onset[a], Math.max(0, 1 - Math.abs(i - 0.3) / 4));
      offset[b] = Math.max(offset[b], Math.max(0, 1 - Math.abs(i + 0.2) / 5));
    }
    for (let t = start; t < start + length; t++) frame[t * C + c] = 0.8;
    velocity[start * C + c] = 0.5 + 0.05 * k;
  });
  return {frames: F, onset, offset, frame, velocity};
}

const PYTHON = [[0.203, 0.598, 64, 64], [0.703, 0.948, 66, 70], [1.003, 2.198, 64, 76], [1.303, 1.598, 71, 83], [1.313, 3.308, 74, 89], [2.503, 3.098, 40, 96]];

test('decoder matches the Python reference', () => {
  const notes = decodeGaps(curves()).map(n => [n.start, n.end, n.pitch, n.velocity])
    .sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  assert.equal(notes.length, PYTHON.length);
  notes.forEach((n, i) => {
    assert.ok(Math.abs(n[0] - PYTHON[i][0]) < 1e-3, 'onset ' + i);
    assert.ok(Math.abs(n[1] - PYTHON[i][1]) < 1e-3, 'offset ' + i);
    assert.equal(n[2], PYTHON[i][2]);
    assert.equal(n[3], PYTHON[i][3]);
  });
});

test('resamples 44.1 kHz to 16 kHz keeping the tone', () => {
  const tone = Float32Array.from({length: 44100}, (_, i) => Math.sin(2 * Math.PI * 440 * i / 44100));
  const out = resample(tone, 44100, 16000);
  assert.equal(out.length, 16000);
  let err = 0;
  for (let i = 200; i < 15800; i++) err = Math.max(err, Math.abs(out[i] - Math.sin(2 * Math.PI * 440 * i / 16000)));
  assert.ok(err < 0.02, String(err));
});
