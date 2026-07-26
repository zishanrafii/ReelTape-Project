import { makeId } from '../utils/id.js';

// Non-destructive automation lane: an ordered list of {timeSec, value}
// breakpoints against the shared timeline. Editing/writing a lane never
// touches the underlying audio — playback just reads the lane and
// schedules real AudioParam ramps (see scheduleOnParam), the same way a
// desktop DAW automates volume/pan.
export class AutomationLane {
  constructor(param = 'volume') {
    this.id = makeId('auto');
    this.param = param; // 'volume' | 'pan' (more params can reuse this later, e.g. effect sends)
    this.enabled = true;
    this.points = []; // [{timeSec, value}] kept sorted by timeSec
  }

  addPoint(timeSec, value) {
    this.points = this.points.filter((p) => Math.abs(p.timeSec - timeSec) > 0.02);
    this.points.push({ timeSec: Math.max(0, timeSec), value });
    this.points.sort((a, b) => a.timeSec - b.timeSec);
  }

  removeNear(timeSec, toleranceSec = 0.15) {
    this.points = this.points.filter((p) => Math.abs(p.timeSec - timeSec) > toleranceSec);
  }

  clear() { this.points = []; }

  get hasPoints() { return this.points.length > 0; }

  // Linear-interpolated value at an arbitrary time; falls back to the
  // static fader/pan value when the lane is empty or disabled.
  valueAt(timeSec, fallback) {
    if (!this.enabled || !this.points.length) return fallback;
    if (timeSec <= this.points[0].timeSec) return this.points[0].value;
    const last = this.points[this.points.length - 1];
    if (timeSec >= last.timeSec) return last.value;
    for (let i = 0; i < this.points.length - 1; i++) {
      const a = this.points[i], b = this.points[i + 1];
      if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
        const t = (timeSec - a.timeSec) / (b.timeSec - a.timeSec || 1);
        return a.value + (b.value - a.value) * t;
      }
    }
    return fallback;
  }

  // Schedules real ramps onto a live AudioParam for playback starting at
  // ctxNow (AudioContext currentTime) which corresponds to timelineStartSec
  // on this lane's timeline.
  scheduleOnParam(audioParam, ctxNow, timelineStartSec, fallback) {
    audioParam.cancelScheduledValues(ctxNow);
    if (!this.enabled || !this.points.length) {
      audioParam.setValueAtTime(fallback, ctxNow);
      return;
    }
    audioParam.setValueAtTime(this.valueAt(timelineStartSec, fallback), ctxNow);
    this.points
      .filter((p) => p.timeSec > timelineStartSec)
      .forEach((p) => audioParam.linearRampToValueAtTime(p.value, ctxNow + (p.timeSec - timelineStartSec)));
  }

  toJSON() {
    return { id: this.id, param: this.param, enabled: this.enabled, points: this.points };
  }

  static fromJSON(data) {
    const lane = new AutomationLane(data.param);
    Object.assign(lane, data);
    return lane;
  }
}
