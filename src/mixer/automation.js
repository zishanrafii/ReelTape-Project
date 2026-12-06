import { makeId } from '../utils/id.js';

const MODES = new Set(['read', 'write', 'touch', 'latch']);
const CURVES = new Set(['linear', 'hold', 'smooth']);

// Persistent, non-destructive automation lane. Times are timeline seconds;
// Web Audio AudioParam events are scheduled against the audio clock.
export class AutomationLane {
  constructor(param = 'volume') {
    this.id = makeId('auto');
    this.param = param;
    this.enabled = true;
    this.mode = 'read';
    this.curve = 'linear';
    this.points = [];
  }

  addPoint(timeSec, value, curve = this.curve) {
    const time = Math.max(0, Number(timeSec) || 0);
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    this.points = this.points.filter((p) => Math.abs(p.timeSec - time) > 0.005);
    this.points.push({ timeSec: time, value: numeric, curve: CURVES.has(curve) ? curve : 'linear' });
    this.points.sort((a, b) => a.timeSec - b.timeSec);
  }

  removeNear(timeSec, toleranceSec = 0.15) {
    this.points = this.points.filter((p) => Math.abs(p.timeSec - timeSec) > toleranceSec);
  }
  clear() { this.points = []; }
  get hasPoints() { return this.points.length > 0; }
  setMode(mode) { if (MODES.has(mode)) this.mode = mode; return this.mode; }

  valueAt(timeSec, fallback) {
    if (!this.enabled || !this.points.length) return fallback;
    const points = this.points;
    if (timeSec <= points[0].timeSec) return points[0].value;
    const last = points[points.length - 1];
    if (timeSec >= last.timeSec) return last.value;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1];
      if (timeSec < a.timeSec || timeSec > b.timeSec) continue;
      if (a.curve === 'hold') return a.value;
      const t = (timeSec - a.timeSec) / Math.max(1e-9, b.timeSec - a.timeSec);
      const shaped = a.curve === 'smooth' ? t * t * (3 - 2 * t) : t;
      return a.value + (b.value - a.value) * shaped;
    }
    return fallback;
  }

  scheduleOnParam(audioParam, ctxNow, timelineStartSec, fallback) {
    audioParam.cancelScheduledValues(ctxNow);
    const initial = this.valueAt(timelineStartSec, fallback);
    audioParam.setValueAtTime(initial, ctxNow);
    if (!this.enabled || !this.points.length) return;
    const future = this.points.filter((p) => p.timeSec > timelineStartSec);
    let previousTime = timelineStartSec;
    let previousValue = initial;
    future.forEach((p) => {
      const at = ctxNow + (p.timeSec - timelineStartSec);
      const duration = Math.max(0, p.timeSec - previousTime);
      if (p.curve === 'hold') audioParam.setValueAtTime(p.value, at);
      else if (p.curve === 'smooth' && duration > 0.005 && typeof audioParam.setValueCurveAtTime === 'function') {
        const samples = new Float32Array(33);
        for (let i=0;i<samples.length;i++){const t=i/(samples.length-1);const shaped=t*t*(3-2*t);samples[i]=previousValue+(p.value-previousValue)*shaped;}
        audioParam.setValueCurveAtTime(samples, ctxNow + (previousTime-timelineStartSec), duration);
      } else audioParam.linearRampToValueAtTime(p.value, at);
      previousTime = p.timeSec; previousValue = p.value;
    });
  }

  toJSON() {
    return { id: this.id, param: this.param, enabled: this.enabled, mode: this.mode, curve: this.curve, points: this.points };
  }
  static fromJSON(data = {}) {
    const lane = new AutomationLane(data.param || 'volume');
    Object.assign(lane, data);
    lane.mode = MODES.has(lane.mode) ? lane.mode : 'read';
    lane.curve = CURVES.has(lane.curve) ? lane.curve : 'linear';
    lane.points = Array.isArray(lane.points) ? lane.points.filter((p) => Number.isFinite(p.timeSec) && Number.isFinite(p.value)).sort((a,b) => a.timeSec-b.timeSec) : [];
    return lane;
  }
}

export function automationLaneKey(insertId, param) { return `${insertId}:${param}`; }
export const AUTOMATION_MODES = Object.freeze([...MODES]);
export const AUTOMATION_CURVES = Object.freeze([...CURVES]);
