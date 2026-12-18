import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeDetections} from '../lib/merge.js';

test('keeps GAPS and fills its silent stretches with Basic Pitch', () => {
  const note = (start, pitch) => ({start, end: start + 0.1, pitch});
  const gaps = [note(0.1, 64), note(0.5, 66), note(0.9, 64), note(1.3, 71)];
  const basic = [note(0.1, 64), note(0.12, 52), note(0.5, 66), note(0.9, 64), note(1.3, 71),
    ...Array.from({length: 8}, (_, i) => note(4 + i * 0.2, 42))];
  const {notes, fromBasic} = mergeDetections(gaps, basic);
  assert.equal(fromBasic, 8);
  assert.deepEqual(notes.filter(n => n.start < 2).map(n => n.pitch), [64, 66, 64, 71]);
  assert.equal(notes.filter(n => n.start >= 4).length, 8);
});
