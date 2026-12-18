import test from 'node:test';
import assert from 'node:assert/strict';
import {separateStem, chunkCount} from '../lib/demucs.js';

const SEGMENT = 343980;
// Fake onnxruntime: the "model" returns the input as every stem, scaled per stem.
const ort = {Tensor: class { constructor(type, data, dims) { this.data = data; this.dims = dims; } }};
function fakeSession(failFirst = false) {
  let calls = 0;
  return {
    calls: () => calls,
    async run({mix}) {
      calls++;
      if (failFirst && calls === 1) throw new Error("Failed to execute 'mapAsync' on 'GPUBuffer': [Device] is lost.");
      const out = new Float32Array(6 * 2 * SEGMENT);
      for (let s = 0; s < 6; s++) out.set(mix.data.map(v => v * (s + 1)), s * 2 * SEGMENT);
      return {stems: {data: out}};
    },
  };
}

test('overlap-add reproduces the stem across chunks', async () => {
  const n = SEGMENT * 2 + 1000;
  const left = Float32Array.from({length: n}, (_, i) => Math.sin(i / 50));
  const right = Float32Array.from({length: n}, (_, i) => Math.cos(i / 70));
  const {left: l, right: r} = await separateStem(ort, fakeSession(), left, right, 'guitar');
  assert.equal(chunkCount(n), 3);
  for (const i of [10, SEGMENT - 5, SEGMENT + 3000, n - 10]) {
    assert.ok(Math.abs(l[i] - 5 * left[i]) < 1e-4, 'left ' + i);
    assert.ok(Math.abs(r[i] - 5 * right[i]) < 1e-4, 'right ' + i);
  }
});

test('continues on a new session when the GPU is lost', async () => {
  const n = SEGMENT + 5000;
  const left = Float32Array.from({length: n}, (_, i) => Math.sin(i / 30)), right = left;
  const backup = fakeSession();
  let recovered = 0;
  const result = await separateStem(ort, fakeSession(true), left, right, 'guitar', () => {}, async () => { recovered++; return backup; });
  assert.equal(recovered, 1);
  assert.equal(result.session, backup);
  assert.equal(backup.calls(), 2);
  assert.ok(Math.abs(result.left[100] - 5 * left[100]) < 1e-4);
});
