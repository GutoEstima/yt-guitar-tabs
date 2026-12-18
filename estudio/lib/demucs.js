// Demucs 6-stem source separation with onnxruntime-web (WebGPU, or WebAssembly
// when no GPU is available). Only the guitar stem is kept.
export const SAMPLE_RATE = 44100;
const SEGMENT = 343980; // the exported graph's fixed input length (7.8 s)
const OVERLAP = SEGMENT >> 2;
const STRIDE = SEGMENT - OVERLAP;
export const STEMS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];

export async function createSession(ort, modelUrl, log = () => {}, {allowGpu = true} = {}) {
  const attempts = allowGpu && typeof navigator !== 'undefined' && navigator.gpu ? [['webgpu'], ['wasm']] : [['wasm']];
  let lastError;
  for (const providers of attempts) {
    try {
      const session = await ort.InferenceSession.create(modelUrl, {executionProviders: providers, graphOptimizationLevel: 'all'});
      return {session, provider: providers[0]};
    } catch (error) {
      lastError = error;
      console.warn('onnxruntime', providers[0], error);
      log('Falha ao iniciar com ' + providers[0] + ': ' + (error.message || error));
    }
  }
  throw lastError;
}

// Same overlap-add as the reference demucs-onnx implementation: quarter-segment
// overlap with triangular fades.
export function transition(length) {
  const window = new Float32Array(SEGMENT).fill(1);
  for (let i = 0; i < OVERLAP; i++) {
    const v = i / (OVERLAP - 1);
    window[i] = v;
    window[SEGMENT - 1 - i] = v;
  }
  return window.subarray(0, length);
}

export function chunkCount(samples) {
  return Math.max(1, Math.ceil(samples / STRIDE));
}

// recover(error) is called when a run fails (e.g. the GPU device is lost); it
// returns a new session to retry the same chunk with, or throws.
export async function separateStem(ort, session, left, right, stem = 'guitar', progress = () => {}, recover = null) {
  const row = STEMS.indexOf(stem);
  const total = left.length;
  const outL = new Float32Array(total), outR = new Float32Array(total), weight = new Float32Array(total);
  const input = new Float32Array(2 * SEGMENT);
  const chunks = chunkCount(total);
  for (let c = 0; c < chunks; c++) {
    const start = c * STRIDE, end = Math.min(start + SEGMENT, total), length = end - start;
    input.fill(0);
    input.set(left.subarray(start, end), 0);
    input.set(right.subarray(start, end), SEGMENT);
    const tensor = new ort.Tensor('float32', input, [1, 2, SEGMENT]);
    let stems, data;
    try {
      stems = (await session.run({mix: tensor})).stems;
      data = stems.data instanceof Float32Array ? stems.data : await stems.getData();
    } catch (error) {
      if (!recover) throw error;
      session = await recover(error);
      stems = (await session.run({mix: tensor})).stems;
      data = stems.data instanceof Float32Array ? stems.data : await stems.getData();
      recover = null; // only fall back once
    }
    const w = transition(length);
    const baseL = row * 2 * SEGMENT, baseR = baseL + SEGMENT;
    for (let i = 0; i < length; i++) {
      outL[start + i] += data[baseL + i] * w[i];
      outR[start + i] += data[baseR + i] * w[i];
      weight[start + i] += w[i];
    }
    tensor.dispose?.();
    stems.dispose?.();
    progress((c + 1) / chunks);
  }
  for (let i = 0; i < total; i++) {
    const w = Math.max(weight[i], 1e-8);
    outL[i] /= w; outR[i] /= w;
  }
  return {left: outL, right: outR, session};
}
