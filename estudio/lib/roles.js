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

function splitAttack(attack, split, rhythm, lead) {
  const lowest = Math.min(...attack.notes.map(n => n.pitch));
  // Chords (3+ notes) stay in the rhythm part. In single notes and pairs, a
  // high note is lead unless it is the fifth or octave of a low power chord.
  if (attack.notes.length >= 3) { rhythm.push(...attack.notes); return; }
  for (const n of attack.notes) {
    const partOfPowerChord = n.pitch !== lowest && lowest < split && n.pitch - lowest <= 12;
    (n.pitch >= split && !partOfPowerChord ? lead : rhythm).push(n);
  }
}

// notes: [{start, end, pitch, ...}] -> {rhythm: notes[], lead: notes[]} | null
// Works in windows: only where low and high notes actually sound together (two
// guitars at once) are they split by register. Elsewhere one guitar is playing,
// so the whole window goes to one part (the closer register) and a riff that
// jumps between registers is not torn apart.
export function splitByRole(notes, {minGap = 8, minShare = 0.12, window = 3} = {}) {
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
  const end = sorted[sorted.length - 1].start;
  for (let from = sorted[0].start; from <= end; from += window) {
    const group = attacks.filter(a => a.time >= from && a.time < from + window);
    if (!group.length) continue;
    const lows = group.flatMap(a => a.notes).filter(n => n.pitch < split);
    const highs = group.filter(a => Math.min(...a.notes.map(n => n.pitch)) >= split);
    // High attacks that start while a low note is still sounding (or with it).
    const together = highs.filter(h => lows.some(l => l.start <= h.time + 0.04 && h.time < l.end - 0.02)).length;
    const both = lows.length >= 3 && highs.length >= 3 && together >= 0.5 * highs.length;
    if (both) { for (const attack of group) splitAttack(attack, split, rhythm, lead); continue; }
    const pitches = group.flatMap(a => a.notes.map(n => n.pitch)).sort((a, b) => a - b);
    // One guitar alone: give the window to the part whose register it is closer to.
    const median = pitches[pitches.length >> 1];
    (Math.abs(median - high) < Math.abs(median - low) ? lead : rhythm).push(...group.flatMap(a => a.notes));
  }
  const share = Math.min(rhythm.length, lead.length) / notes.length;
  return share >= minShare ? {rhythm, lead} : null;
}
