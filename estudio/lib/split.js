// Split a guitar stem into separate guitars by where they sit in the stereo
// field. Covers and studio mixes usually pan two guitars to opposite sides;
// each time-frequency bin is assigned to the guitar whose pan it matches.
import {fft, hann} from './dsp.js';

const N = 4096, HOP = 1024;

function analyse(left, right, rate, visit) {
  const frames = Math.ceil(left.length / HOP) + 1;
  const window = hann(N);
  const lr = new Float64Array(N), li = new Float64Array(N), rr = new Float64Array(N), ri = new Float64Array(N);
  const lo = Math.ceil(70 * N / rate), hi = Math.min(N / 2, Math.floor(8000 * N / rate));
  for (let t = 0; t < frames; t++) {
    const start = t * HOP - N / 2;
    for (let i = 0; i < N; i++) {
      const k = start + i, w = window[i];
      lr[i] = k >= 0 && k < left.length ? left[k] * w : 0;
      rr[i] = k >= 0 && k < right.length ? right[k] * w : 0;
      li[i] = 0; ri[i] = 0;
    }
    fft(lr, li); fft(rr, ri);
    visit(t, start, lr, li, rr, ri, lo, hi);
  }
}

const BINS = 41; // pan histogram from -1 (left) to +1 (right)

export function panProfile(left, right, rate) {
  const histogram = new Float64Array(BINS);
  const sums = new Float64Array(N / 2 + 1), diffs = new Float64Array(N / 2 + 1);
  analyse(left, right, rate, (t, start, lr, li, rr, ri, lo, hi) => {
    let peak = 0;
    for (let k = lo; k <= hi; k++) {
      const a = Math.hypot(lr[k], li[k]), b = Math.hypot(rr[k], ri[k]);
      sums[k] = a + b; diffs[k] = b - a;
      if (sums[k] > peak) peak = sums[k];
    }
    // Only the strong partials of each frame vote, with compressed weight, so a
    // dense distorted guitar does not drown out a sparser lead on the other side.
    for (let k = lo; k <= hi; k++) {
      const sum = sums[k];
      if (sum < 1e-6 || sum < peak * 0.05) continue;
      histogram[Math.round(diffs[k] / sum * 20) + 20] += Math.sqrt(sum);
    }
  });
  // Light smoothing, then peaks that carry real energy.
  const smooth = histogram.map((_, i) => 0.25 * (histogram[i - 1] ?? histogram[i]) + 0.5 * histogram[i] + 0.25 * (histogram[i + 1] ?? histogram[i]));
  const total = smooth.reduce((a, b) => a + b, 0) || 1;
  const peaks = [];
  for (let i = 0; i < BINS; i++) {
    if (smooth[i] < (smooth[i - 1] ?? 0) || smooth[i] < (smooth[i + 1] ?? 0)) continue;
    let mass = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(BINS - 1, i + 3); j++) mass += smooth[j];
    peaks.push({pan: (i - 20) / 20, mass: mass / total});
  }
  peaks.sort((a, b) => b.mass - a.mass);
  const kept = [];
  for (const p of peaks) if (!kept.some(q => Math.abs(q.pan - p.pan) < 0.3)) kept.push(p);
  return {peaks: kept, histogram: Array.from(smooth, v => v / total)};
}

// Decide whether the guitars are spread across the stereo field.
// Guitars on opposite sides: at least 5% of the strong partials sit clearly
// left and 5% clearly right. A single guitar with a wide stereo effect can pass
// this test too; the caller compares the transcriptions and merges duplicates.
export function stereoPlan(profile) {
  const h = profile.histogram;
  let leftMass = 0, rightMass = 0, leftPeak = -1, rightPeak = -1;
  for (let i = 0; i < h.length; i++) {
    const pan = (i - 20) / 20;
    if (pan <= -0.3) { leftMass += h[i]; if (leftPeak < 0 || h[i] > h[leftPeak]) leftPeak = i; }
    else if (pan >= 0.3) { rightMass += h[i]; if (rightPeak < 0 || h[i] > h[rightPeak]) rightPeak = i; }
  }
  if (leftMass < 0.05 || rightMass < 0.05) return null;
  // Require a dip in the middle: one broad hump means the guitars (or reverb)
  // are spread around the centre, and splitting by side would just halve them.
  let centre = 0, count = 0;
  for (let i = 17; i <= 23; i++) { centre += h[i]; count++; }
  if (centre / count > 0.7 * Math.min(h[leftPeak], h[rightPeak])) return null;
  // Centre each guitar on the strongest pan position on its side.
  return [(leftPeak - 20) / 20, (rightPeak - 20) / 20];
}

// Share of the smaller transcription whose notes also appear in the other one
// (same pitch, attack within 50 ms). High values mean one guitar heard twice.
export function overlapShare(a, b) {
  const [small, large] = a.length <= b.length ? [a, b] : [b, a];
  if (!small.length) return 0;
  const byPitch = new Map();
  for (const n of large) { if (!byPitch.has(n.pitch)) byPitch.set(n.pitch, []); byPitch.get(n.pitch).push(n.start); }
  let shared = 0;
  for (const n of small) if ((byPitch.get(n.pitch) || []).some(t => Math.abs(t - n.start) < 0.05)) shared++;
  return shared / small.length;
}

const sideName = pan => pan < -0.15 ? 'esquerda' : pan > 0.15 ? 'direita' : 'centro';
export function partNames(centers) {
  return centers.map((c, i) => `Guitarra ${i + 1} (${sideName(c)})`);
}

// Soft masks around each pan centre; returns one mono signal per guitar.
export function splitByPan(left, right, rate, centers, progress = () => {}) {
  const width = Math.max(0.12, Math.min(...centers.slice(1).map((c, i) => c - centers[i])) / 3);
  const outputs = centers.map(() => new Float32Array(left.length));
  const norm = new Float32Array(left.length);
  const window = hann(N);
  const re = centers.map(() => new Float64Array(N)), im = centers.map(() => new Float64Array(N));
  const frames = Math.ceil(left.length / HOP) + 1;
  analyse(left, right, rate, (t, start, lr, li, rr, ri, lo, hi) => {
    for (let s = 0; s < centers.length; s++) { re[s].fill(0); im[s].fill(0); }
    for (let k = 1; k < N / 2; k++) {
      const a = Math.hypot(lr[k], li[k]), b = Math.hypot(rr[k], ri[k]);
      const pan = (b - a) / (a + b + 1e-9);
      const weights = centers.map(c => Math.exp(-(((pan - c) / width) ** 2)));
      const sum = weights.reduce((x, y) => x + y, 0) + 1e-9;
      for (let s = 0; s < centers.length; s++) {
        const m = weights[s] / sum;
        const xr = 0.5 * (lr[k] + rr[k]) * m, xi = 0.5 * (li[k] + ri[k]) * m;
        re[s][k] = xr; im[s][k] = xi;
        re[s][N - k] = xr; im[s][N - k] = -xi;
      }
    }
    for (let s = 0; s < centers.length; s++) {
      fft(re[s], im[s], true);
      const out = outputs[s];
      for (let i = 0; i < N; i++) {
        const j = start + i;
        if (j < 0 || j >= out.length) continue;
        out[j] += re[s][i] / N * window[i];
        if (s === 0) norm[j] += window[i] * window[i];
      }
    }
    if (t % 64 === 0) progress(t / frames);
  });
  for (const out of outputs) for (let i = 0; i < out.length; i++) out[i] /= norm[i] > 1e-3 ? norm[i] : 1;
  return outputs;
}
