// GAPS was trained on clean (classical) guitar: it is precise on single notes and
// legato lines but can go silent on heavily distorted rhythm parts, where Basic
// Pitch still hears the notes. Per window, keep GAPS unless it found far fewer
// notes than Basic Pitch.
export function mergeDetections(gaps, basic, {window = 2, minRatio = 0.3} = {}) {
  const end = Math.max(0, ...gaps.map(n => n.start), ...basic.map(n => n.start)) + window;
  const out = [];
  let fromBasic = 0;
  for (let from = 0; from < end; from += window) {
    const inWindow = set => set.filter(n => n.start >= from && n.start < from + window);
    const g = inWindow(gaps), b = inWindow(basic);
    if (b.length >= 4 && g.length < minRatio * b.length) { out.push(...b); fromBasic += b.length; }
    else out.push(...g);
  }
  out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  return {notes: out, fromBasic};
}
