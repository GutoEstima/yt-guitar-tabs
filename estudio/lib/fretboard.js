// JavaScript port of runner/engine/fingerings.py: group polyphonic plucks,
// then search string/fret paths across the performance.

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function* product(pools, index = 0, prefix = []) {
  if (index === pools.length) { yield prefix; return; }
  for (const item of pools[index]) yield* product(pools, index + 1, [...prefix, item]);
}

// tuning: open-string MIDI pitches from string 1 (highest) downward.
export function shapes(notes, tuning, frets) {
  const pools = notes.map(n => tuning
    .map((p, i) => [i + 1, n.pitch - p])
    .filter(([, f]) => f >= 0 && f <= frets));
  if (pools.length > tuning.length) return [];
  const possible = [];
  for (const grip of product(pools)) {
    if (new Set(grip.map(([s]) => s)).size !== grip.length) continue;
    const stopped = [...new Set(grip.map(([, f]) => f).filter(Boolean))].sort((a, b) => a - b);
    if (stopped.length && stopped[stopped.length - 1] - stopped[0] > (stopped[0] >= 7 ? 5 : 4)) continue;
    // A partial barre may cover contiguous strings fretted higher, but an
    // open string (or a lower fretted note) breaks the barre.
    let fingers = 0;
    const byString = new Map(grip);
    for (const fret of stopped) {
      let last = null;
      for (const string of grip.filter(([, f]) => f === fret).map(([s]) => s).sort((a, b) => a - b)) {
        let broken = false;
        if (last !== null) for (let s = last + 1; s < string; s++) if ((byString.get(s) ?? fret) < fret) broken = true;
        if (last === null || broken) fingers++;
        last = string;
      }
    }
    if (fingers <= 4) possible.push(grip);
  }
  return possible;
}

function localCost(grip) {
  const frets = grip.map(([, f]) => f).filter(Boolean);
  if (!frets.length) return 0;
  return Math.max(0, Math.max(...frets) - Math.min(...frets) - 2) ** 2 * 0.55 + 0.065 * Math.max(...frets);
}

function placement(grip) {
  const frets = grip.map(([, f]) => f).filter(Boolean);
  return frets.length ? median(frets) : null;
}

// notes: [{start, end, pitch, velocity, strength}] -> events [{time, notes:[...with string, fret]}]
export function mapGuitar(input, tuning, fretCount = 22) {
  const notes = input.map(n => ({...n})).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const groups = [];
  for (const n of notes) {
    const current = groups[groups.length - 1];
    if (!current || n.start - current[0].start > 0.035 || current.some(p => p.pitch === n.pitch)) groups.push([]);
    groups[groups.length - 1].push(n);
  }
  const dropped = [], events = [], history = [];
  // Each state: [cost, ringing Map(string -> [fret, end]), hand, backpointer]
  let states = [[0, new Map(), null, null]];
  for (const group of groups) {
    let options = shapes(group, tuning, fretCount);
    while (group.length && !options.length) {
      let loser = group[0];
      for (const n of group) if (n.strength < loser.strength) loser = n;
      group.splice(group.indexOf(loser), 1);
      dropped.push(loser);
      options = group.length ? shapes(group, tuning, fretCount) : [];
    }
    if (!group.length) continue;
    const time = group[0].start;
    const unique = new Map();
    for (const grip of options) {
      const hand = placement(grip);
      const cost = localCost(grip);
      states.forEach(([prevCost, rings, prevHand], i) => {
        const active = new Map([...rings].filter(([, [, end]]) => end > time));
        const shift = hand === null || prevHand === null ? 0 : Math.abs(hand - prevHand);
        let penalty = 0.48 * shift;
        group.forEach((n, k) => {
          const [string, fret] = grip[k];
          if (active.has(string)) penalty += Math.min(3.5, 7 * (active.get(string)[1] - time));
          active.set(string, [fret, n.end]);
        });
        const held = [...active.values()].map(([f]) => f).filter(Boolean);
        if (held.length) penalty += 0.55 * Math.max(0, Math.max(...held) - Math.min(...held) - 4);
        const total = prevCost + cost + penalty;
        const newHand = hand ?? prevHand;
        const key = JSON.stringify([[...active].sort((a, b) => a[0] - b[0]), newHand]);
        if (!unique.has(key) || total < unique.get(key)[0]) unique.set(key, [total, active, newHand, [i, grip]]);
      });
    }
    states = [...unique.values()].sort((a, b) => a[0] - b[0]).slice(0, 32);
    history.push(states.map(s => s[3]));
    events.push({time, notes: group});
  }
  let index = 0;
  for (let e = events.length - 1; e >= 0; e--) {
    const [prev, grip] = history[e][index];
    events[e].notes.forEach((n, k) => { n.string = grip[k][0]; n.fret = grip[k][1]; });
    index = prev;
  }
  return {events, dropped};
}

export function limitSustains(events) {
  const recent = new Map();
  for (const event of events) for (const n of event.notes) {
    const previous = recent.get(n.string);
    if (previous) previous.end = Math.min(previous.end, n.start);
    recent.set(n.string, n);
  }
}
