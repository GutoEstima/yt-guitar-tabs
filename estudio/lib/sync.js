// Automatic alignment of a Guitar Pro score to a recording.
// 1. Chroma features from the audio and from the score's notes.
// 2. Multiscale subsequence DTW (coarse full search, fine banded search).
// 3. Snap note attacks to detected onsets in the audio and spread the
//    correction to neighbouring notes.
import {magnitude, normalize} from './dsp.js';

const N_FFT = 4096;
const HOP = 512;
const COARSE = 8;

export function chromaFromAudio(audio, rate, progress) {
  const hop = Math.round(HOP * rate / 22050);
  const n = rate > 30000 ? N_FFT * 2 : N_FFT;
  const frames = Math.max(1, Math.ceil(audio.length / hop));
  const bins = n / 2 + 1;
  const pitchClass = new Int8Array(bins).fill(-1);
  const weight = new Float32Array(bins);
  for (let k = 1; k < bins; k++) {
    const f = k * rate / n;
    if (f < 55 || f > 5000) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    pitchClass[k] = ((Math.round(midi) % 12) + 12) % 12;
    weight[k] = 1 - Math.min(1, Math.abs(midi - Math.round(midi)) * 1.4); // favour bins close to a semitone
  }
  const spectrum = new Float64Array(bins);
  const chroma = new Float32Array(frames * 12);
  const energy = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    magnitude(audio, t * hop - n / 2, n, spectrum);
    const row = chroma.subarray(t * 12, t * 12 + 12);
    let peak = 0, total = 0;
    for (let k = 1; k < bins; k++) if (pitchClass[k] >= 0) { peak = Math.max(peak, spectrum[k]); total += spectrum[k]; }
    // Only spectral peaks count, so broadband noise and speech do not flatten the chroma.
    for (let k = 2; k < bins - 1; k++) {
      const pc = pitchClass[k], v = spectrum[k];
      if (pc < 0 || v < spectrum[k - 1] || v < spectrum[k + 1] || v < peak * 0.03) continue;
      row[pc] += Math.log1p(50 * v / peak) * weight[k];
    }
    normalize(row);
    energy[t] = total;
    if (progress && t % 512 === 0) progress(t / frames);
  }
  // Quiet frames (talking pauses, silence) match nothing in particular.
  const sorted = Float32Array.from(energy).sort();
  const loud = sorted[Math.floor(sorted.length * 0.95)] || 1;
  for (let t = 0; t < frames; t++) if (energy[t] < loud * 0.04) chroma.subarray(t * 12, t * 12 + 12).fill(1 / Math.sqrt(12));
  return {chroma, frames, fps: rate / hop, novelty: audioNovelty(audio, rate, hop, frames)};
}

// Spectral flux sampled on the chroma grid, scaled to 0..1 against the local maximum.
function audioNovelty(audio, rate, hop, frames) {
  const n = 2048, bins = n / 2 + 1;
  let prev = new Float64Array(bins), cur = new Float64Array(bins);
  const flux = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    magnitude(audio, t * hop - n / 2, n, cur);
    let sum = 0;
    for (let k = 3; k < bins; k++) {
      const v = Math.log1p(100 * cur[k]);
      if (v > prev[k]) sum += v - prev[k];
      prev[k] = v;
    }
    flux[t] = sum;
  }
  return scaleNovelty(flux, Math.round(rate / hop * 3));
}

function scaleNovelty(values, radius) {
  const frames = values.length;
  // Subtract a local mean, then divide by a local maximum.
  const prefix = new Float64Array(frames + 1);
  for (let t = 0; t < frames; t++) prefix[t + 1] = prefix[t] + values[t];
  const lifted = new Float32Array(frames);
  const w = Math.max(2, radius >> 3);
  for (let t = 0; t < frames; t++) {
    const a = Math.max(0, t - w), b = Math.min(frames, t + w + 1);
    lifted[t] = Math.max(0, values[t] - (prefix[b] - prefix[a]) / (b - a));
  }
  const out = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    let peak = 1e-9;
    for (let k = Math.max(0, t - radius); k < Math.min(frames, t + radius + 1); k += 4) peak = Math.max(peak, lifted[k]);
    out[t] = Math.min(1, lifted[t] / peak);
  }
  return smooth(out);
}

function smooth(values) {
  const out = new Float32Array(values.length);
  for (let t = 0; t < values.length; t++) {
    out[t] = 0.5 * values[t] + 0.25 * (values[t - 1] ?? values[t]) + 0.25 * (values[t + 1] ?? values[t]);
  }
  return out;
}

export function chromaFromNotes(notes, duration, fps) {
  const frames = Math.max(1, Math.ceil(duration * fps) + 1);
  const chroma = new Float32Array(frames * 12);
  const partials = [[0, 1], [12, 0.6], [19, 0.35], [24, 0.25], [28, 0.15]];
  for (const note of notes) {
    const first = Math.max(0, Math.round(note.time * fps));
    const ring = Math.min(Math.max(note.end - note.time, 0.15), 2.5);
    const last = Math.min(frames - 1, Math.round((note.time + ring) * fps));
    for (let t = first; t <= last; t++) {
      const decay = Math.exp(-(t - first) / fps / 0.8);
      for (const [interval, amount] of partials) {
        chroma[t * 12 + (note.pitch + interval) % 12] += decay * amount;
      }
    }
  }
  for (let t = 0; t < frames; t++) normalize(chroma.subarray(t * 12, t * 12 + 12));
  const attacks = new Float32Array(frames);
  for (const note of notes) attacks[Math.max(0, Math.min(frames - 1, Math.round(note.time * fps)))] = 1;
  return {chroma, frames, novelty: smooth(attacks)};
}

export function pool(features, factor) {
  const {chroma, frames} = features;
  const count = Math.ceil(frames / factor);
  const out = new Float32Array(count * 12);
  for (let t = 0; t < frames; t++) {
    const target = Math.floor(t / factor) * 12;
    for (let c = 0; c < 12; c++) out[target + c] += chroma[t * 12 + c];
  }
  for (let t = 0; t < count; t++) normalize(out.subarray(t * 12, t * 12 + 12));
  const novelty = new Float32Array(count);
  for (let t = 0; t < frames; t++) novelty[Math.floor(t / factor)] = Math.max(novelty[Math.floor(t / factor)], features.novelty[t]);
  return {chroma: out, frames: count, novelty};
}

const ONSET_WEIGHT = 0.35;
export function cost(a, i, b, j) {
  let dot = 0;
  const x = a.chroma, y = b.chroma;
  for (let c = 0; c < 12; c++) dot += x[i * 12 + c] * y[j * 12 + c];
  return (1 - ONSET_WEIGHT) * (1 - dot) + ONSET_WEIGHT * Math.abs(a.novelty[i] - b.novelty[j]);
}

// Banded subsequence DTW. Rows are score frames, columns audio frames.
// ranges[i] = [lo, hi] inclusive audio columns allowed for row i.
function dtw(score, audio, ranges) {
  const rows = score.frames;
  const offsets = new Int32Array(rows + 1);
  for (let i = 0; i < rows; i++) offsets[i + 1] = offsets[i] + (ranges[i][1] - ranges[i][0] + 1);
  const D = new Float32Array(offsets[rows]);
  const step = new Uint8Array(offsets[rows]); // 0 diag, 1 up (score advances), 2 left (audio advances)
  const at = (i, j) => {
    if (i < 0) return 0; // free start anywhere in the audio
    const [lo, hi] = ranges[i];
    if (j < lo || j > hi) return Infinity;
    return D[offsets[i] + j - lo];
  };
  for (let i = 0; i < rows; i++) {
    const [lo, hi] = ranges[i];
    for (let j = lo; j <= hi; j++) {
      const c = cost(score, i, audio, j);
      let best, move;
      if (i === 0) {
        const left = j > lo ? D[offsets[0] + j - 1 - lo] + c : Infinity;
        best = c; move = 0;
        if (left < best) { best = left; move = 2; }
      } else {
        const diag = at(i - 1, j - 1) + c;
        const up = at(i - 1, j) + c;
        const left = j > lo ? D[offsets[i] + j - 1 - lo] + c : Infinity;
        best = diag; move = 0;
        if (up < best) { best = up; move = 1; }
        if (left < best) { best = left; move = 2; }
      }
      D[offsets[i] + j - lo] = best;
      step[offsets[i] + j - lo] = move;
    }
  }
  // Free end: best column on the last row.
  const [lo, hi] = ranges[rows - 1];
  let j = lo, bestEnd = Infinity;
  for (let x = lo; x <= hi; x++) {
    const v = D[offsets[rows - 1] + x - lo];
    if (v < bestEnd) { bestEnd = v; j = x; }
  }
  const path = [];
  let i = rows - 1;
  while (i >= 0) {
    path.push([i, j]);
    const move = step[offsets[i] + j - ranges[i][0]];
    if (i === 0 && move !== 2) break;
    if (move === 0) { i--; j--; } else if (move === 1) { i--; } else { j--; }
  }
  path.reverse();
  return {path, total: bestEnd};
}

function fullRanges(rows, cols) {
  return Array.from({length: rows}, () => [0, cols - 1]);
}

function bandFromCoarse(path, rows, cols, factor, radius) {
  const lo = new Int32Array(rows).fill(cols), hi = new Int32Array(rows).fill(-1);
  for (const [ci, cj] of path) {
    for (let i = ci * factor; i < Math.min(rows, ci * factor + factor); i++) {
      lo[i] = Math.min(lo[i], cj * factor);
      hi[i] = Math.max(hi[i], cj * factor + factor - 1);
    }
  }
  const ranges = [];
  let prevLo = 0;
  for (let i = 0; i < rows; i++) {
    if (hi[i] < 0) { lo[i] = lo[i - 1] ?? 0; hi[i] = hi[i - 1] ?? 0; }
    const a = Math.max(prevLo, Math.max(0, lo[i] - radius));
    const b = Math.min(cols - 1, Math.max(a, hi[i] + radius));
    ranges.push([a, b]);
    prevLo = a;
  }
  // Upper bounds must also be non-decreasing for a valid band.
  for (let i = rows - 2; i >= 0; i--) ranges[i][1] = Math.min(ranges[i][1], ranges[i + 1][1]);
  for (let i = 0; i < rows; i++) ranges[i][1] = Math.max(ranges[i][1], ranges[i][0]);
  return ranges;
}

// Piecewise-linear monotonic map from score seconds to audio seconds.
export function warpFromPath(path, fps) {
  const sums = new Map();
  for (const [i, j] of path) {
    const entry = sums.get(i) || [0, 0];
    entry[0] += j; entry[1]++;
    sums.set(i, entry);
  }
  const points = [...sums].sort((a, b) => a[0] - b[0]).map(([i, [s, c]]) => [i / fps, s / c / fps]);
  for (let k = 1; k < points.length; k++) points[k][1] = Math.max(points[k][1], points[k - 1][1]);
  return points;
}

export function interpolate(points, x) {
  if (!points.length) return x;
  if (x <= points[0][0]) return points[0][1] + (x - points[0][0]);
  const last = points[points.length - 1];
  if (x >= last[0]) return last[1] + (x - last[0]);
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid][0] <= x) lo = mid; else hi = mid; }
  const [x0, y0] = points[lo], [x1, y1] = points[hi];
  return x1 === x0 ? y0 : y0 + (y1 - y0) * (x - x0) / (x1 - x0);
}

// Spectral-flux onsets at ~11.6 ms resolution.
export function detectOnsets(audio, rate) {
  const n = 1024, hop = Math.round(256 * rate / 22050);
  const frames = Math.ceil(audio.length / hop);
  const bins = n / 2 + 1;
  let prev = new Float64Array(bins), cur = new Float64Array(bins);
  const flux = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    magnitude(audio, t * hop - n / 2, n, cur);
    let sum = 0;
    for (let k = 2; k < bins; k++) {
      const v = Math.log1p(100 * cur[k]);
      const d = v - prev[k];
      if (d > 0) sum += d;
      prev[k] = v;
    }
    flux[t] = sum;
  }
  // Adaptive threshold: local mean over ±0.25 s.
  const w = Math.max(2, Math.round(0.25 * rate / hop));
  const onsets = [];
  let acc = 0;
  const prefix = new Float64Array(frames + 1);
  for (let t = 0; t < frames; t++) prefix[t + 1] = prefix[t] + flux[t];
  for (let t = 1; t < frames - 1; t++) {
    if (flux[t] < flux[t - 1] || flux[t] < flux[t + 1]) continue;
    const a = Math.max(0, t - w), b = Math.min(frames, t + w + 1);
    const mean = (prefix[b] - prefix[a]) / (b - a);
    const strength = flux[t] - mean * 1.2;
    if (strength > 0) onsets.push({time: t * hop / rate, strength: strength / (mean + 1e-6)});
    acc++;
  }
  return onsets;
}

function nearestOnset(onsets, center, radius, width) {
  let lo = 0, hi = onsets.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (onsets[mid].time < center - radius) lo = mid + 1; else hi = mid; }
  let best = null, bestScore = 0;
  for (let m = lo; m < onsets.length && onsets[m].time <= center + radius; m++) {
    const dt = onsets[m].time - center;
    const score = Math.min(onsets[m].strength, 4) * Math.exp(-((dt / width) ** 2));
    if (score > bestScore) { bestScore = score; best = onsets[m]; }
  }
  return {best, score: bestScore};
}

function localMedian(values, times, i, span) {
  const near = [];
  for (let k = 0; k < values.length; k++) if (values[k] !== null && Math.abs(times[k] - times[i]) <= span) near.push(values[k]);
  if (!near.length) return null;
  near.sort((a, b) => a - b);
  return near[near.length >> 1];
}

// Time of the onset most recently assigned on the path ending at best[i][k].
function lastAssigned(best, i, k) {
  while (i >= 0 && k >= 0) {
    const cell = best[i][k];
    if (cell.option) return cell.option.onset.time;
    k = cell.from; i--;
  }
  return null;
}

// Subsequence DTW can squeeze the first or last notes onto one spot when they
// share harmony with their neighbours. Re-extrapolate the edges with the
// typical tempo ratio when the warp there is implausibly flat or steep.
function repairEdges(times, predicted) {
  const n = times.length;
  if (n < 6) return predicted;
  const slopes = [];
  for (let i = 1; i < n; i++) {
    const dt = times[i] - times[i - 1];
    if (dt > 0.05) slopes.push({i, slope: (predicted[i] - predicted[i - 1]) / dt});
  }
  if (slopes.length < 4) return predicted;
  const sorted = slopes.map(s => s.slope).sort((a, b) => a - b);
  const typical = sorted[sorted.length >> 1];
  const ok = s => s.slope > typical * 0.75 && s.slope < typical * 1.4;
  const out = predicted.slice();
  // Start: first run of three plausible intervals.
  for (let k = 0; k + 2 < slopes.length; k++) {
    if (ok(slopes[k]) && ok(slopes[k + 1]) && ok(slopes[k + 2])) {
      const anchor = slopes[k].i - 1;
      for (let i = 0; i < anchor; i++) out[i] = out[anchor] - (times[anchor] - times[i]) * typical;
      break;
    }
  }
  for (let k = slopes.length - 1; k - 2 >= 0; k--) {
    if (ok(slopes[k]) && ok(slopes[k - 1]) && ok(slopes[k - 2])) {
      const anchor = slopes[k].i;
      for (let i = anchor + 1; i < n; i++) out[i] = out[anchor] + (times[i] - times[anchor]) * typical;
      break;
    }
  }
  return out;
}

function snapToOnsets(times, warp, onsets) {
  const predicted = repairEdges(times, times.map(t => interpolate(warp, t)));
  // Pass 1: wide search to measure the local lag of the DTW path.
  const rough = predicted.map(p => {
    const {best, score} = nearestOnset(onsets, p, 0.35, 0.2);
    return best && score > 0.5 ? best.time - p : null;
  });
  const lag = times.map((t, i) => localMedian(rough, times, i, 6) ?? 0);
  // Pass 2: monotonic assignment of attacks to onsets (each onset used once),
  // favouring strong onsets close to the lag-corrected prediction.
  const centers = predicted.map((p, i) => p + lag[i]);
  // The first and last seconds are where the DTW is least reliable: search wider there.
  const first = times[0], last = times[times.length - 1];
  const candidates = centers.map((center, i) => {
    const edge = times[i] - first < 3 || last - times[i] < 3;
    const radius = edge ? 0.8 : 0.3, width = edge ? 0.45 : 0.2;
    const list = [];
    for (const onset of onsets) {
      const dt = onset.time - center;
      if (dt < -radius) continue;
      if (dt > radius) break;
      list.push({onset, score: Math.min(onset.strength, 4) / 4 * Math.exp(-((dt / width) ** 2))});
    }
    return list;
  });
  // best[i]: array per candidate (+ "none" at the end) of {value, from}
  const best = [];
  for (let i = 0; i < times.length; i++) {
    const options = [...candidates[i].filter(c => c.score > 0.08), null];
    const row = options.map(option => {
      const own = option ? option.score : 0;
      if (!i) return {option, value: own, from: -1};
      let value = -Infinity, from = -1;
      best[i - 1].forEach((prev, k) => {
        const lastTime = lastAssigned(best, i - 1, k);
        if (option && lastTime !== null && option.onset.time <= lastTime + 0.004
            && Math.abs(times[i] - times[i - 1]) > 1e-6) return;
        if (prev.value > value) { value = prev.value; from = k; }
      });
      return {option, value: value + own, from};
    });
    best.push(row);
  }
  const residual = new Array(times.length).fill(null);
  if (best.length) {
    let k = best[best.length - 1].reduce((m, x, idx, arr) => x.value > arr[m].value ? idx : m, 0);
    for (let i = best.length - 1; i >= 0; i--) {
      const cell = best[i][k];
      if (cell.option) residual[i] = cell.option.onset.time - predicted[i];
      k = cell.from;
    }
  }
  const known = [];
  residual.forEach((r, i) => { if (r !== null) known.push(i); });
  const fill = i => {
    let lo = -1, hi = known.length;
    for (let m = 0; m < known.length; m++) { if (known[m] <= i) lo = m; else { hi = m; break; } }
    if (lo < 0 && hi >= known.length) return lag[i];
    if (lo < 0) return residual[known[hi]];
    if (hi >= known.length) return residual[known[lo]];
    const a = known[lo], b = known[hi];
    return residual[a] + (residual[b] - residual[a]) * (times[i] - times[a]) / (times[b] - times[a] || 1);
  };
  const out = times.map((t, i) => predicted[i] + (residual[i] ?? fill(i)));
  for (let i = 1; i < out.length; i++) if (out[i] <= out[i - 1]) out[i] = out[i - 1] + 0.005;
  return {points: times.map((t, i) => [t, out[i]]), snapped: known.length};
}

// guideNotes (default: notes) drive the alignment, e.g. every track when the video
// has the whole band; notes and bars are what gets moved onto the recording clock.
export function alignScore({audio, rate, notes, bars, duration, guideNotes = notes}, progress = () => {}) {
  if (!notes.length) throw new Error('A faixa escolhida não tem notas.');
  progress('Analisando o áudio', 0);
  const audioFeatures = chromaFromAudio(audio, rate, p => progress('Analisando o áudio', p * 0.5));
  const scoreFeatures = chromaFromNotes(guideNotes, duration, audioFeatures.fps);
  progress('Alinhando a partitura', 0.5);
  const coarseScore = pool(scoreFeatures, COARSE);
  const coarseAudio = pool(audioFeatures, COARSE);
  if (coarseScore.frames * coarseAudio.frames > 60e6) throw new Error('Vídeo ou música longos demais para alinhar.');
  const coarse = dtw(coarseScore, coarseAudio, fullRanges(coarseScore.frames, coarseAudio.frames));
  progress('Refinando o alinhamento', 0.65);
  const ranges = bandFromCoarse(coarse.path, scoreFeatures.frames, audioFeatures.frames, COARSE, 48);
  const fine = dtw(scoreFeatures, audioFeatures, ranges);
  const warp = warpFromPath(fine.path, audioFeatures.fps);
  progress('Ajustando cada ataque', 0.8);
  const onsets = detectOnsets(audio, rate);
  const attackTimes = [...new Set(notes.map(n => n.time))].sort((a, b) => a - b);
  const {points, snapped} = snapToOnsets(attackTimes, warp, onsets);
  // Final map: attack points refined by onsets, DTW warp in between.
  const map = t => {
    if (t <= points[0][0]) return interpolate(warp, t) + (points[0][1] - interpolate(warp, points[0][0]));
    if (t >= points[points.length - 1][0]) {
      const [x, y] = points[points.length - 1];
      return interpolate(warp, t) + (y - interpolate(warp, x));
    }
    return interpolate(points, t);
  };
  const audioDuration = audio.length / rate;
  const clamp = t => Math.min(Math.max(0, t), audioDuration);
  const alignedNotes = notes.map(n => {
    const time = clamp(map(n.time));
    return {...n, time, end: Math.max(time + 0.03, clamp(map(n.end)))};
  });
  const alignedBars = bars.map(b => ({...b, start: clamp(map(b.start)), end: clamp(map(b.end))}));
  const meanCost = fine.path.reduce((sum, [i, j]) => sum + cost(scoreFeatures, i, audioFeatures, j), 0) / Math.max(1, fine.path.length);
  progress('Pronto', 1);
  return {
    notes: alignedNotes, bars: alignedBars, warp: points,
    quality: {meanCost, confidence: Math.max(0, Math.min(1, 1 - meanCost / 0.35)), snapped, attacks: attackTimes.length},
  };
}
