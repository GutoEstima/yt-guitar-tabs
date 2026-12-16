// Guitar Pro (gp3/gp4/gp5) import through alphaTab. alphaTab is passed in so the
// same code runs in the browser bundle and in Node tests.

const SUPPORTED = /\.(gp3|gp4|gp5)$/i;

export function supportedGuitarProName(name) {
  return SUPPORTED.test(name || '');
}

export function parseGuitarPro(alphaTab, bytes) {
  const settings = new alphaTab.Settings();
  const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes), settings);
  const tracks = score.tracks.map((track, index) => {
    const staff = track.staves[0];
    const tuning = [...(staff.tuning || [])]; // alphaTab lists the highest string first
    return {
      index,
      name: track.name || 'Faixa ' + (index + 1),
      tuning,
      strings: tuning.length,
      capo: staff.capo || 0,
      percussion: Boolean(staff.isPercussion),
      noteCount: countNotes(track),
    };
  });
  return {score, settings, title: score.title || '', artist: score.artist || '', tracks};
}

function countNotes(track) {
  let count = 0;
  for (const staff of track.staves) for (const bar of staff.bars) for (const voice of bar.voices)
    for (const beat of voice.beats) count += beat.notes.length;
  return count;
}

// Suggest the track that most likely matches a guitar video: a fretted,
// non-percussion track with the most notes (ties favour six strings).
export function defaultTrack(tracks) {
  const candidates = tracks.filter(t => !t.percussion && t.strings >= 4 && t.noteCount > 0);
  candidates.sort((a, b) => (b.strings === 6) - (a.strings === 6) || b.noteCount - a.noteCount);
  return (candidates[0] ?? tracks[0])?.index ?? 0;
}

// Play the song through alphaTab's MIDI generator so repeats, alternate endings
// and jumps are unrolled exactly like Guitar Pro plays them. Returns notes and
// bars in "score seconds" (the tempo map of the file).
export function playedNotes(alphaTab, parsed, trackIndices) {
  const {score, settings} = parsed;
  const tempos = [];
  const handler = new Proxy({addTempo(tick, bpm) { tempos.push({tick, bpm}); }},
    {get: (target, key) => key in target ? target[key] : () => {}});
  const generator = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
  generator.generate();
  const lookup = generator.tickLookup;
  const ppq = 960;
  tempos.sort((a, b) => a.tick - b.tick);
  if (!tempos.length || tempos[0].tick > 0) tempos.unshift({tick: 0, bpm: score.tempo || 120});
  // Precompute seconds at each tempo change.
  const marks = [];
  let seconds = 0;
  for (let i = 0; i < tempos.length; i++) {
    if (i) seconds += (tempos[i].tick - tempos[i - 1].tick) / ppq * 60 / tempos[i - 1].bpm;
    marks.push({...tempos[i], seconds});
  }
  const toSeconds = tick => {
    let lo = 0, hi = marks.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (marks[mid].tick <= tick) lo = mid; else hi = mid - 1; }
    const mark = marks[lo];
    return mark.seconds + (tick - mark.tick) / ppq * 60 / mark.bpm;
  };

  const bars = [];
  const notes = [];
  const open = new Map(); // "track:string" -> note, to extend ties
  let section = null;
  for (const played of lookup.masterBars) {
    const masterBar = played.masterBar;
    if (masterBar.section) section = masterBar.section.text || masterBar.section.marker || section;
    const bar = {
      index: bars.length,
      number: masterBar.index + 1,
      start: toSeconds(played.start),
      end: toSeconds(played.end),
      section: masterBar.section ? (masterBar.section.text || masterBar.section.marker || null) : null,
    };
    bars.push(bar);
    for (const trackIndex of trackIndices) {
      const track = score.tracks[trackIndex];
      const staff = track?.staves[0];
      if (!staff || staff.isPercussion) continue;
      const strings = staff.tuning.length;
      const sourceBar = staff.bars[masterBar.index];
      if (!sourceBar) continue;
      for (const voice of sourceBar.voices) {
        for (const beat of voice.beats) {
          if (beat.isRest || !beat.notes.length) continue;
          const startTick = played.start + beat.playbackStart;
          const endTick = startTick + beat.playbackDuration;
          const start = toSeconds(startTick);
          const end = toSeconds(endTick);
          for (const note of beat.notes) {
            const string = strings - note.string + 1; // 1 = highest string
            const key = trackIndex + ':' + string;
            if (note.isTieDestination) {
              const previous = open.get(key);
              if (previous) { previous.end = Math.max(previous.end, end); continue; }
            }
            if (note.isDead) continue;
            const item = {
              time: start, end, pitch: note.realValue, string, fret: note.fret,
              track: trackIndex, bar: bar.index,
              velocity: Math.max(1, Math.min(127, Math.round(note.dynamics !== undefined ? 32 + note.dynamics * 12 : 80))),
            };
            if (note.isHarmonic && note.harmonicType === alphaTab.model.HarmonicType.Natural) item.harmonic = true;
            notes.push(item);
            open.set(key, item);
          }
        }
      }
    }
  }
  notes.sort((a, b) => a.time - b.time || a.string - b.string);
  const duration = bars.length ? bars[bars.length - 1].end : 0;
  return {notes, bars, duration};
}
