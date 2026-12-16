import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {parseCsv, reviewEstimate, reviewWithOpenRouter} from '../../desktop/review.js';

const STANDARD = [64, 59, 55, 50, 45, 40];
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

test('parses the model CSV and rejects invalid rows', () => {
  const notes = parseCsv('```csv\nstart,string,fret,end\n0.500,2,3,1.000\n1.000,6,0,2.000\n```', 10, 25, 100, STANDARD);
  assert.deepEqual(notes.map(n => [n.start, n.string, n.fret, n.pitch]), [[10.5, 2, 3, 62], [11, 6, 0, 40]]);
  assert.throws(() => parseCsv('start,string,fret,end\n0.5,7,3,1', 0, 15, 100, STANDARD));
  assert.throws(() => parseCsv('nope', 0, 15, 100, STANDARD));
});

test('estimates cost per 15 s passage', () => {
  const estimate = reviewEstimate(40);
  assert.equal(estimate.blocks, 3);
  assert.ok(estimate.twoPasses.high > estimate.onePass.high);
});

test('sends audio and frames per passage and keeps answers', {skip: !hasFfmpeg}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-'));
  const video = join(dir, 'v.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=d=20:s=320x240:r=10', '-f', 'lavfi', '-i', 'sine=d=20', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', video]);
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    const text = body.input[0].content[0].text;
    const window = Number(/entire ([\d.]+) second/.exec(text)[1]);
    return new Response(JSON.stringify({status: 'completed', output: [{type: 'message', content: [{type: 'output_text', text: `start,string,fret,end\n0.100,1,${window > 10 ? 5 : 7},0.400`}]}]}), {status: 200});
  };
  try {
    const score = {events: [{time: 1, notes: [{start: 1, end: 2, pitch: 64, string: 1, fret: 0, strength: 0.3}]}]};
    const result = await reviewWithOpenRouter({key: 'sk-or-test', passes: 2, update() {}, ffmpeg: 'ffmpeg', video, score, workDir: join(dir, 'work'), tuning: STANDARD, duration: 20});
    assert.equal(calls.length, 4);
    assert.equal(calls[0].model, 'openai/gpt-6.3-astra');
    const content = calls[0].input[0].content;
    assert.equal(content[1].type, 'input_audio');
    assert.ok(content.filter(c => c.type === 'input_image').length >= 20);
    assert.match(calls[1].input[0].content[0].text, /verification pass/);
    assert.deepEqual(result.notes.map(n => [n.start, n.fret]), [[0.1, 5], [15.1, 7]]);
    assert.ok(existsSync(join(dir, 'work', '0-1.json')));
    // A retry reuses saved answers and pays nothing.
    await reviewWithOpenRouter({key: 'k', passes: 2, update() {}, ffmpeg: 'ffmpeg', video, score, workDir: join(dir, 'work'), tuning: STANDARD, duration: 20});
    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = original;
  }
});
