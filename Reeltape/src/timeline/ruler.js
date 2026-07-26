// Bars & beats time ruler. Converts between seconds and musical position at
// a given BPM/time-signature, and renders the ruler strip above the lanes.
// This is real conversion math (not decorative) — the same secToBar/
// barToSec functions drive snap-to-grid and quantize.
export function secToBeat(sec, bpm) {
  return sec / (60 / bpm);
}
export function beatToSec(beat, bpm) {
  return beat * (60 / bpm);
}
export function secToBar(sec, bpm, beatsPerBar = 4) {
  const beat = secToBeat(sec, bpm);
  const bar = Math.floor(beat / beatsPerBar) + 1;
  const beatInBar = Math.floor(beat % beatsPerBar) + 1;
  return { bar, beat: beatInBar };
}
export function gridSec(bpm, division = 1) {
  // division: 1 = quarter note (one beat), 2 = eighth, 4 = sixteenth, 0.25 = whole bar (at 4/4)
  return (60 / bpm) / division;
}

export function renderRuler(container, { pxPerSecond, bpm, beatsPerBar = 4, durationSec = 60 }) {
  container.innerHTML = '';
  container.className = 'timeline-ruler';
  const width = Math.max(600, (durationSec + 8) * pxPerSecond);
  container.style.width = `${width}px`;

  const beatSec = 60 / bpm;
  const totalBeats = Math.ceil((durationSec + 8) / beatSec);
  for (let b = 0; b <= totalBeats; b++) {
    const sec = b * beatSec;
    const x = sec * pxPerSecond;
    const isBarStart = b % beatsPerBar === 0;
    const tick = document.createElement('div');
    tick.className = isBarStart ? 'ruler-tick bar' : 'ruler-tick beat';
    tick.style.left = `${x}px`;
    if (isBarStart) {
      const label = document.createElement('span');
      label.className = 'ruler-label';
      label.textContent = String(Math.floor(b / beatsPerBar) + 1);
      tick.appendChild(label);
    }
    container.appendChild(tick);
  }
  return container;
}
