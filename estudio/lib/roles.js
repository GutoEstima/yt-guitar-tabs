// When both guitars share the centre of the mix, split transcribed notes by
// role: the low register (riffs, power chords, strums) goes to the rhythm part,
// the high register (melodies, solos) to the lead part. The split point comes
// from a two-cluster fit of the pitches. Returns null when there is no clear
// second register or one part would be tiny.

function twoMeans(values) {
  const sorted = [...values].sort((a, b) => a - b);
  let low = sorted[Math.floor(sorted.length * 0.25)], high = sorted[Math.floor(sorted.length * 0.85)];
  for (let i = 0; i < 20; i++) {
    const split = (low + high) / 2;
    const a = sorted.filter(v => v < split), b = sorted.filter(v => v >= split);
    if (!a.length || !b.length) break;
    low = a.reduce((x, y) => x + y, 0) / a.length;
    high = b.reduce((x, y) => x + y, 0) / b.length;
  }
  return {low, high, split: (low + high) / 2};
}

// notes: [{start, end, pitch, ...}] -> {rhythm: notes[], lead: notes[]} | null
export function splitByRole(notes, {minGap = 8, minShare = 0.12} = {}) {
  if (notes.length < 20) return null;
  const {low, high, split} = twoMeans(notes.map(n => n.pitch));
  if (high - low < minGap) return null;
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const attacks = [];
  for (const n of sorted) {
    const last = attacks[attacks.length - 1];
    if (last && n.start - last.time < 0.04) last.notes.push(n);
    else attacks.push({time: n.start, notes: [n]});
  }
  const rhythm = [], lead = [];
  for (const attack of attacks) {
    const lowest = Math.min(...attack.notes.map(n => n.pitch));
    // Chords (3+ notes) stay in the rhythm part. In single notes and pairs, a
    // high note is lead unless it is the fifth or octave of a low power chord.
    if (attack.notes.length >= 3) { rhythm.push(...attack.notes); continue; }
    for (const n of attack.notes) {
      const partOfPowerChord = n.pitch !== lowest && lowest < split && n.pitch - lowest <= 12;
      (n.pitch >= split && !partOfPowerChord ? lead : rhythm).push(n);
    }
  }
  const share = Math.min(rhythm.length, lead.length) / notes.length;
  return share >= minShare ? {rhythm, lead} : null;
}
