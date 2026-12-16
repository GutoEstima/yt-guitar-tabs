import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as alphaTab from '@coderline/alphatab';
import {asciiTab, buildScore, groupAttacks, guitarProFile, midiFile, STANDARD} from '../lib/score.js';
import {parseGuitarPro, playedNotes} from '../lib/gp.js';

const reference = JSON.parse(readFileSync(new URL('../../public/data/score.json', import.meta.url)));

test('GP import of the bundled exercise reproduces its tab', () => {
  const parsed = parseGuitarPro(alphaTab, readFileSync(new URL('../../public/songs/practice001/tab.gp5', import.meta.url)));
  const played = playedNotes(alphaTab, parsed, [0]);
  const score = buildScore({title: 't', artist: 'a', duration: 12, tuning: STANDARD, events: groupAttacks(played.notes), bars: played.bars});
  assert.deepEqual(score.events.map(e => [e.time, e.notes.map(n => [n.string, n.fret])]),
    reference.events.map(e => [e.time, e.notes.map(n => [n.string, n.fret]).sort((a, b) => a[0] - b[0])]));
});

test('exports round-trip through Guitar Pro and MIDI', () => {
  const bytes = guitarProFile(alphaTab, reference, STANDARD, 0);
  const parsed = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings());
  const back = playedNotes(alphaTab, {score: parsed, settings: new alphaTab.Settings()}, [0]);
  const expected = reference.events.flatMap(e => e.notes.map(n => [n.string, n.fret])).sort();
  assert.deepEqual(back.notes.map(n => [n.string, n.fret]).sort(), expected);
  const midi = midiFile(reference, 6);
  assert.equal(String.fromCharCode(...midi.slice(0, 4)), 'MThd');
  assert.match(asciiTab(reference, STANDARD), /sec {2}0\.00/);
});
