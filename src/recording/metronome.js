// Metronome + count-in. Uses its own oscillators against the shared
// AudioContext so clicks stay in sync with anything else playing.
export class Metronome {
  constructor(ctx) {
    this.ctx = ctx;
    this.bpm = 100;
    this.on = false;
    this._timer = null;
  }

  setBpm(bpm) {
    this.bpm = bpm;
    if (this.on) this.start();
  }

  _click(accent = false) {
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.frequency.value = accent ? 1400 : 1000;
    g.gain.value = 0.18;
    g.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.05);
    osc.connect(g).connect(this.ctx.destination);
    osc.start();
    osc.stop(this.ctx.currentTime + 0.05);
  }

  start() {
    this.stop();
    this.on = true;
    const interval = 60000 / this.bpm;
    let beat = 0;
    this._click(true);
    this._timer = setInterval(() => {
      beat = (beat + 1) % 4;
      this._click(beat === 0);
    }, interval);
  }

  stop() {
    this.on = false;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  // Resolves once `beats` count-in clicks have played, calling onTick(remaining) each beat.
  runCountIn(beats, onTick) {
    return new Promise((resolve) => {
      if (beats <= 0) return resolve();
      const interval = 60000 / this.bpm;
      let count = 0;
      const tick = () => {
        count += 1;
        if (onTick) onTick(beats - count + 1);
        this._click(count === 1);
        if (count >= beats) resolve();
        else setTimeout(tick, interval);
      };
      tick();
    });
  }
}
