// Continuous auto-scroll of the lyrics box, independent of playback (a
// simple constant-speed scroll, same behavior as the original app) plus an
// optional "teleprompter mode" which just uses a slower, steadier default
// and hides the chord strip for a cleaner read.
const SCROLL_SPEEDS = ['Off', 'Slow', 'Medium', 'Fast', 'Fastest'];
const SCROLL_PX = [0, 0.4, 0.9, 1.6, 2.6];

export class AutoScroller {
  constructor(scrollEl) {
    this.scrollEl = scrollEl;
    this.running = false;
    this.speedIdx = 2;
    this._raf = null;
  }

  static get speedLabels() { return SCROLL_SPEEDS; }

  setSpeedIndex(idx) {
    this.speedIdx = idx;
  }

  start() {
    if (this.running) return;
    this.running = true;
    const step = () => {
      const px = SCROLL_PX[this.speedIdx] || 0;
      if (px > 0) this.scrollEl.scrollTop += px;
      this._raf = requestAnimationFrame(step);
    };
    this._raf = requestAnimationFrame(step);
  }

  stop() {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  reset() {
    this.scrollEl.scrollTop = 0;
  }
}
