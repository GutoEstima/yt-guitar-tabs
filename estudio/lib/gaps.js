// GAPS guitar transcription (Riley et al., MIT-licensed checkpoint) running as
// ONNX, with a JavaScript port of the high-resolution onset/offset decoder from
// piano_transcription_inference (revision 7568dc7), using the thresholds of
// runner/engine/gaps_model.py.
export const RATE = 16000;
const SEGMENT = RATE * 10;
const FPS = 100;
const CLASSES = 88;
const BEGIN_NOTE = 21;
const ONSET_THRESHOLD = 0.3, OFFSET_THRESHOLD = 0.3, FRAME_THRESHOLD = 0.1;
const VELOCITY_SCALE = 128;

// Windowed-sinc resampler (any ratio), mono Float32Array in and out.
export function resample(input, from, to) {
  if (from === to) return input;
  const ratio = to / from, length = Math.floor(input.length * ratio);
  const out = new Float32Array(length);
  const cutoff = Math.min(1, ratio) * 0.95, half = 16;
  const scale = Math.max(1, 1 / ratio);
  for (let i = 0; i < length; i++) {
    const centre = i / ratio;
    const first = Math.ceil(centre - half * scale), last = Math.floor(centre + half * scale);
    let acc = 0, norm = 0;
    for (let j = first; j <= last; j++) {
      const x = (j - centre) * cutoff;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const w = 0.5 + 0.5 * Math.cos(Math.PI * (j - centre) / (half * scale + 1));
      const k = sinc * w;
      norm += k;
      if (j >= 0 && j < input.length) acc += input[j] * k;
    }
    out[i] = acc / norm;
  }
  return out;
}

// Run the network over 10 s segments with 50% overlap and stitch them back.
export async function gapsOutputs(ort, session, audio, progress = () => {}) {
  const padded = new Float32Array(Math.max(1, Math.ceil(audio.length / SEGMENT)) * SEGMENT);
  padded.set(audio);
  const starts = [];
  for (let p = 0; p + SEGMENT <= padded.length; p += SEGMENT / 2) starts.push(p);
  const frames = Math.floor(audio.length / RATE * FPS);
  const keys = ['onset', 'offset', 'frame', 'velocity'];
  const out = Object.fromEntries(keys.map(k => [k, new Float32Array(frames * CLASSES)]));
  const segmentFrames = SEGMENT / RATE * FPS; // 1000 (the model returns 1001)
  for (const [n, start] of starts.entries()) {
    const tensor = new ort.Tensor('float32', padded.subarray(start, start + SEGMENT), [1, SEGMENT]);
    const result = await session.run({audio: tensor});
    // deframe(): first segment keeps [0, 750), middle ones [250, 750), the last [250, 1000)
    const from = n === 0 ? 0 : segmentFrames * 0.25;
    const to = n === starts.length - 1 && n !== 0 ? segmentFrames : starts.length === 1 ? segmentFrames : segmentFrames * 0.75;
    const offset = n === 0 ? 0 : segmentFrames * 0.75 + (n - 1) * segmentFrames * 0.5;
    for (const key of keys) {
      const data = result[key].data;
      for (let f = from; f < to; f++) {
        const target = offset + f - from;
        if (target >= frames) break;
        out[key].set(data.subarray(f * CLASSES, f * CLASSES + CLASSES), target * CLASSES);
      }
      result[key].dispose?.();
    }
    progress((n + 1) / starts.length);
  }
  return {frames, ...out};
}

function binarize(reg, frames, threshold, neighbour) {
  const binary = new Uint8Array(frames * CLASSES), shift = new Float32Array(frames * CLASSES);
  for (let k = 0; k < CLASSES; k++) {
    const x = n => reg[n * CLASSES + k];
    for (let n = neighbour; n < frames - neighbour; n++) {
      if (!(x(n) > threshold)) continue;
      let monotonic = true;
      for (let i = 0; i < neighbour; i++) {
        if (x(n - i) < x(n - i - 1)) monotonic = false;
        if (x(n + i) < x(n + i + 1)) monotonic = false;
      }
      if (!monotonic) continue;
      binary[n * CLASSES + k] = 1;
      shift[n * CLASSES + k] = x(n - 1) > x(n + 1)
        ? (x(n + 1) - x(n - 1)) / (x(n) - x(n + 1)) / 2
        : (x(n + 1) - x(n - 1)) / (x(n) - x(n - 1)) / 2;
    }
  }
  return {binary, shift};
}

// Port of note_detection_with_onset_offset_regress for every pitch.
export function decodeGaps({frames, onset, offset, frame, velocity}) {
  const on = binarize(onset, frames, ONSET_THRESHOLD, 2);
  const off = binarize(offset, frames, OFFSET_THRESHOLD, 4);
  const notes = [];
  for (let k = 0; k < CLASSES; k++) {
    const at = i => i * CLASSES + k;
    let bgn = null, disappear = null, occur = null;
    const push = (b, fin, offsetShift) => notes.push({
      start: (b + on.shift[at(b)]) / FPS, end: (fin + offsetShift) / FPS, pitch: k + BEGIN_NOTE,
      velocity: Math.max(1, Math.min(127, Math.floor(velocity[at(b)] * VELOCITY_SCALE))),
    });
    for (let i = 0; i < frames; i++) {
      if (on.binary[at(i)] === 1) {
        if (bgn) { push(bgn, Math.max(i - 1, 0), 0); disappear = occur = null; }
        bgn = i;
      }
      if (bgn && i > bgn) {
        if (frame[at(i)] <= FRAME_THRESHOLD && !disappear) disappear = i;
        if (off.binary[at(i)] === 1 && !occur) occur = i;
        if (disappear) {
          const fin = occur && occur - bgn > disappear - occur ? occur : disappear;
          push(bgn, fin, off.shift[at(fin)]);
          bgn = disappear = occur = null;
        }
        if (bgn && (i - bgn >= 600 || i === frames - 1)) {
          push(bgn, i, off.shift[at(i)]);
          bgn = disappear = occur = null;
        }
      }
    }
  }
  // Same filtering as runner/engine/transcribe.py; strength drives later choices.
  return notes.filter(n => n.start >= 0 && n.end > n.start)
    .map(n => ({...n, strength: n.velocity / 127}))
    .sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}
