// Build the player's score.json and the export files (ASCII, MIDI, Guitar Pro).

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const STANDARD = [64, 59, 55, 50, 45, 40];

export function noteName(pitch, octave = false) {
  return NAMES[((pitch % 12) + 12) % 12] + (octave ? Math.floor(pitch / 12) - 1 : '');
}

export function timestamp(seconds) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds) % 60).padStart(2, '0');
}

function setupText(tuning, capo) {
  const standard = tuning.length === 6 && tuning.every((p, i) => p - capo === STANDARD[i]);
  const parts = [];
  if (!standard) parts.push('Tuning ' + [...tuning].reverse().map(p => noteName(p - capo)).join(' '));
  if (capo) parts.push('Capo ' + capo);
  return parts.length ? parts.join(' · ') : 'Standard tuning';
}

function cleanNote(n) {
  const note = {
    string: n.string, fret: n.fret, pitch: n.pitch,
    start: round(n.start ?? n.time), end: round(n.end),
    velocity: Math.max(1, Math.min(127, Math.round(n.velocity ?? 80))),
    strength: round(n.strength ?? (n.velocity ?? 80) / 127, 3),
  };
  if (n.harmonic_touch_fret) note.harmonic_touch_fret = n.harmonic_touch_fret;
  return note;
}

function round(value, digits = 4) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

// Group notes that start together into attacks. Notes need .start (or .time).
export function groupAttacks(notes, tolerance = 0.026) {
  const sorted = notes.map(n => ({...n, start: n.start ?? n.time})).sort((a, b) => a.start - b.start || a.string - b.string);
  const events = [];
  for (const n of sorted) {
    const last = events[events.length - 1];
    if (!last || n.start - last.time > tolerance || last.notes.some(m => m.string === n.string)) events.push({time: n.start, notes: []});
    events[events.length - 1].notes.push(n);
  }
  return events;
}

// bars: [{start, end, section}] in recording seconds (from a Guitar Pro import), or
// omit them to use four-second passages as the original transcriptions do.
export function buildScore({title, artist, source, duration, tuning, capo = 0, events, bars}) {
  const measures = [], sections = [];
  if (bars?.length) {
    bars.forEach((bar, index) => {
      measures.push({number: index + 1, start: round(bar.start), end: round(Math.max(bar.end, bar.start + 0.01))});
      if (bar.section || index === 0) sections.push({name: bar.section || timestamp(bar.start), start: round(bar.start)});
    });
  } else {
    let lastWindow = null;
    for (const event of events) {
      const window = Math.floor(event.time / 4) * 4;
      if (window !== lastWindow) {
        measures.push({number: measures.length + 1, start: window, end: Math.min(window + 4, duration)});
        if (lastWindow === null || Math.floor(lastWindow / 32) !== Math.floor(window / 32)) sections.push({name: timestamp(window), start: window});
        lastWindow = window;
      }
    }
  }
  const measureFor = time => {
    let found = measures[0]?.number ?? 1;
    for (const m of measures) if (m.start <= time + 1e-6) found = m.number; else break;
    return found;
  };
  const out = events.map((event, id) => ({
    id, time: round(event.time), measure: measureFor(event.time),
    notes: event.notes.map(cleanNote).sort((a, b) => a.string - b.string),
  }));
  const labels = tuning.map(p => noteName(p - capo));
  if (labels[0] === 'E' && labels[labels.length - 1] === 'E') labels[0] = 'e';
  return {
    title, artist, source: source || null, duration: round(duration),
    setup: setupText(tuning, capo),
    stringLabels: labels,
    stringNames: tuning.map((p, i) => noteName(p - capo) + ' (s' + (i + 1) + ')'),
    groupLabel: bars?.length ? 'Bar' : 'Passage',
    sections, measures, events: out,
  };
}

// ---- ASCII --------------------------------------------------------------
export function asciiTab(score, tuning, capo = 0) {
  const labels = tuning.map(p => noteName(p - capo, true));
  const lines = [score.title, score.artist, score.source || '',
    'Afinação, grave para agudo: ' + [...labels].reverse().join(' '),
    `Capo: ${capo}; trastes relativos ao capo.`,
    'Tempos em segundos desde o início do vídeo. Números empilhados soam juntos.', ''];
  for (let start = 0; start < score.events.length; start += 12) {
    const block = score.events.slice(start, start + 12);
    const times = block.map(e => e.time.toFixed(2));
    lines.push('sec  ' + times.join(' '));
    labels.forEach((label, index) => {
      const values = block.map(e => String(e.notes.find(n => n.string === index + 1)?.fret ?? '-'));
      lines.push(label.padEnd(3) + ' |' + values.map((v, k) => v.padEnd(times[k].length + 1, '-')).join('') + '|');
    });
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

// ---- MIDI (format 1, one track per string, 120 BPM so ticks map to seconds) ----
function vlq(value) {
  const bytes = [value & 0x7f];
  while ((value >>= 7)) bytes.unshift((value & 0x7f) | 0x80);
  return bytes;
}

function chunk(type, data) {
  const out = [...type].map(c => c.charCodeAt(0));
  const n = data.length;
  out.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  return out.concat(data);
}

export function midiFile(score, strings) {
  const ppq = 960, perSecond = ppq * 2; // 120 BPM
  const tempoTrack = [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0xff, 0x2f, 0];
  const tracks = [chunk('MTrk', tempoTrack)];
  for (let s = 1; s <= strings; s++) {
    const messages = [];
    for (const e of score.events) for (const n of e.notes) if (n.string === s) {
      messages.push([Math.round(n.start * perSecond), 0x90, n.pitch, n.velocity]);
      messages.push([Math.round(n.end * perSecond), 0x80, n.pitch, 0]);
    }
    if (!messages.length) continue;
    messages.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const channel = (s - 1) % 16 === 9 ? 15 : (s - 1) % 16;
    const data = [0, 0xc0 | channel, 25];
    let last = 0;
    for (const [tick, status, pitch, velocity] of messages) {
      data.push(...vlq(tick - last), status | channel, pitch, velocity);
      last = tick;
    }
    data.push(0, 0xff, 0x2f, 0);
    tracks.push(chunk('MTrk', data));
  }
  const header = chunk('MThd', [0, 1, 0, tracks.length, ppq >> 8, ppq & 255]);
  return Uint8Array.from(header.concat(...tracks));
}

// ---- Guitar Pro 7 (.gp) via alphaTex, on a 120 BPM 64th-note grid like the original GP5 export ----
const TEX_NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
function texPitch(p) { return TEX_NAMES[p % 12] + (Math.floor(p / 12) - 1); }

export function alphaTexFor(score, tuning, capo = 0) {
  const events = score.events;
  if (!events.length) return null;
  const first = events[0].time;
  const starts = new Map(), ends = new Map();
  let last = -1;
  for (const event of events) {
    const slot = Math.max(last + 1, Math.round((event.time - first) * 32));
    starts.set(slot, new Map(event.notes.map(n => [n.string, n])));
    for (const n of event.notes) ends.set(slot + ':' + n.string, Math.max(slot + 1, Math.round((n.end - first) * 32)));
    last = slot;
  }
  const stop = 64 * Math.ceil(Math.max(...ends.values()) / 64);
  const boundaries = [...new Set([...starts.keys(), ...ends.values(), ...Array.from({length: stop / 64 + 1}, (_, i) => i * 64)])].sort((a, b) => a - b);
  let ringing = new Map();
  const bars = [];
  let beats = null;
  for (let k = 0; k + 1 < boundaries.length; k++) {
    const a = boundaries[k], b = boundaries[k + 1];
    if (a % 64 === 0) { beats = []; bars.push(beats); }
    ringing = new Map([...ringing].filter(([, v]) => v[1] > a));
    const fresh = starts.get(a) || new Map();
    for (const [s, n] of fresh) ringing.set(s, [n, ends.get(a + ':' + s)]);
    let slot = a;
    while (slot < b) {
      const units = 1 << (Math.floor(Math.log2(b - slot)));
      const duration = 64 / units;
      if (!ringing.size) beats.push('r.' + duration);
      else {
        const notes = [...ringing].sort((x, y) => x[0] - y[0]).map(([s, [n]]) =>
          (slot === a && fresh.has(s) ? n.fret : '-') + '.' + s);
        beats.push((notes.length > 1 ? '(' + notes.join(' ') + ')' : notes[0]) + '.' + duration);
      }
      slot += units;
    }
  }
  const esc = text => String(text || '').replace(/["\\]/g, '');
  return `\\title "${esc(score.title)}"\n\\artist "${esc(score.artist)}"\n\\tempo 120\n.\n` +
    `\\track "Guitar"\n\\tuning (${tuning.map(p => texPitch(p - capo)).join(' ')})\n` + (capo ? `\\capo ${capo}\n` : '') +
    bars.map(beatsInBar => beatsInBar.join(' ')).join(' |\n') + ' |\n';
}

export function guitarProFile(alphaTab, score, tuning, capo = 0) {
  const tex = alphaTexFor(score, tuning, capo);
  if (!tex) return null;
  const settings = new alphaTab.Settings();
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, settings);
  const model = importer.readScore();
  return new alphaTab.exporter.Gp7Exporter().export(model, settings);
}
