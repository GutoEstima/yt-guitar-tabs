// Small DSP helpers shared by the aligner. Audio is mono Float32Array.

const plans = new Map();

function plan(n) {
  let p = plans.get(n);
  if (p) return p;
  const levels = Math.log2(n);
  if (!Number.isInteger(levels)) throw new Error('FFT size must be a power of two');
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i, r = 0;
    for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
  const window = new Float64Array(n);
  for (let i = 0; i < n; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
  p = {rev, cos, sin, window, re: new Float64Array(n), im: new Float64Array(n)};
  plans.set(n, p);
  return p;
}

// Magnitude spectrum (n/2+1 bins) of a Hann-windowed frame starting at `offset`.
export function magnitude(audio, offset, n, out) {
  const {rev, cos, sin, window, re, im} = plan(n);
  for (let i = 0; i < n; i++) {
    const k = offset + i;
    re[rev[i]] = (k >= 0 && k < audio.length ? audio[k] : 0) * window[i];
    im[rev[i]] = 0;
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let j = 0; j < half; j++) {
        const a = start + j, b = a + half;
        const wr = cos[j * step], wi = sin[j * step];
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k], im[k]);
  return out;
}

export function normalize(vector, floor = 1e-9) {
  let sum = 0;
  for (const v of vector) sum += v * v;
  const norm = Math.sqrt(sum);
  if (norm < floor) { vector.fill(1 / Math.sqrt(vector.length)); return 0; }
  for (let i = 0; i < vector.length; i++) vector[i] /= norm;
  return norm;
}

// Parse a 16-bit PCM or 32-bit float mono/stereo WAV into a mono Float32Array.
export function decodeWav(buffer) {
  const view = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer, buffer.byteOffset || 0, buffer.byteLength);
  const tag = (o) => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let offset = 12, format, channels, rate, bits, data;
  while (offset + 8 <= view.byteLength) {
    const id = tag(offset), size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      format = view.getUint16(offset + 8, true); channels = view.getUint16(offset + 10, true);
      rate = view.getUint32(offset + 12, true); bits = view.getUint16(offset + 22, true);
    } else if (id === 'data') {
      data = {start: offset + 8, size: Math.min(size, view.byteLength - offset - 8)};
      break;
    }
    offset += 8 + size + (size & 1);
  }
  if (!data || !channels) throw new Error('Invalid WAV file');
  const bytes = bits / 8, frames = Math.floor(data.size / (bytes * channels));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const at = data.start + (i * channels + c) * bytes;
      sum += format === 3 ? view.getFloat32(at, true) : bits === 16 ? view.getInt16(at, true) / 32768 : 0;
    }
    out[i] = sum / channels;
  }
  return {audio: out, sampleRate: rate};
}

// In-place complex FFT (radix 2). inverse=true computes the unscaled inverse.
export function fft(re, im, inverse = false) {
  const n = re.length;
  const {rev, cos, sin} = plan(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let j = 0; j < half; j++) {
        const a = start + j, b = a + half;
        const wr = cos[j * step], wi = sign * sin[j * step];
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

export function hann(n) {
  return plan(n).window;
}

// Halve the sample rate with a windowed-sinc low-pass filter.
export function downsample2(input) {
  const taps = 63, half = taps >> 1;
  const h = new Float32Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - half;
    const sinc = x === 0 ? 0.9 : Math.sin(Math.PI * 0.9 * x) / (Math.PI * x);
    h[i] = sinc * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (taps - 1)));
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  const out = new Float32Array(Math.floor(input.length / 2));
  for (let o = 0; o < out.length; o++) {
    const c = o * 2;
    let acc = 0;
    for (let k = 0; k < taps; k++) {
      const j = c + k - half;
      if (j >= 0 && j < input.length) acc += input[j] * h[k];
    }
    out[o] = acc;
  }
  return out;
}

// Interleaved or planar stereo WAV (16-bit or float) -> [left, right] Float32Arrays.
export function decodeStereoWav(buffer) {
  const view = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer, buffer.byteOffset || 0, buffer.byteLength);
  const tag = o => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let offset = 12, format, channels, rate, bits, data;
  while (offset + 8 <= view.byteLength) {
    const id = tag(offset), size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      format = view.getUint16(offset + 8, true); channels = view.getUint16(offset + 10, true);
      rate = view.getUint32(offset + 12, true); bits = view.getUint16(offset + 22, true);
    } else if (id === 'data') { data = {start: offset + 8, size: Math.min(size, view.byteLength - offset - 8)}; break; }
    offset += 8 + size + (size & 1);
  }
  if (!data || !channels) throw new Error('Invalid WAV file');
  const bytes = bits / 8, frames = Math.floor(data.size / (bytes * channels));
  const left = new Float32Array(frames), right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const read = c => {
      const at = data.start + (i * channels + c) * bytes;
      return format === 3 ? view.getFloat32(at, true) : view.getInt16(at, true) / 32768;
    };
    left[i] = read(0);
    right[i] = channels > 1 ? read(1) : left[i];
  }
  return {left, right, sampleRate: rate};
}
