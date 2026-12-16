import test from 'node:test';
import assert from 'node:assert/strict';
import {renderCase} from './synthetic.mjs';
import {alignScore} from '../lib/sync.js';

for (const options of [{offset: 6.3}, {offset: 0.2}, {offset: 6.3, band: true}]) {
  test('aligns a warped recording ' + JSON.stringify(options), () => {
    const {audio, rate, played, warp} = renderCase(options);
    const result = alignScore({audio, rate, notes: played.notes, bars: played.bars, duration: played.duration});
    const errors = result.notes.map((n, i) => Math.abs(n.time - warp(played.notes[i].time))).sort((a, b) => a - b);
    const median = errors[errors.length >> 1];
    const p95 = errors[Math.floor(errors.length * 0.95)];
    assert.ok(median < 0.02, 'median ' + median);
    assert.ok(p95 < 0.06, 'p95 ' + p95);
  });
}
