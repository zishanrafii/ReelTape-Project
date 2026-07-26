// Loop region: a [startSec, endSec) window on the timeline. Playback
// looping itself is driven from the existing animation-frame poll in
// app.js (it already checks the playhead every frame to stop at the end
// of the mix) — this module just owns the region's state and draws it.
export class LoopRegion {
  constructor() {
    this.enabled = false;
    this.startSec = 0;
    this.endSec = 4;
  }
  set(startSec, endSec) {
    this.startSec = Math.max(0, Math.min(startSec, endSec));
    this.endSec = Math.max(this.startSec + 0.1, Math.max(startSec, endSec));
  }
  toJSON() { return { enabled: this.enabled, startSec: this.startSec, endSec: this.endSec }; }
  static fromJSON(d) {
    const r = new LoopRegion();
    if (d) Object.assign(r, d);
    return r;
  }
}

export function renderLoopRegion(container, loop, pxPerSecond) {
  let el = container.querySelector('.loop-region');
  if (!loop.enabled) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.className = 'loop-region';
    container.appendChild(el);
  }
  el.style.left = `${loop.startSec * pxPerSecond}px`;
  el.style.width = `${(loop.endSec - loop.startSec) * pxPerSecond}px`;
}
