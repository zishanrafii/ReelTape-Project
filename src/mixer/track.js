import { makeId } from '../utils/id.js';
import { applyFade } from '../utils/dsp.js';
import { AutomationLane } from './automation.js';

// A Track wraps one decoded AudioBuffer plus its mixer state and its
// position on the shared timeline (offsetSec lets tracks/clips be dragged
// to start later than 0, for the "drag & drop clips" / multi-track timeline
// feature).
export class Track {
  constructor({ name, buffer, color, laneId } = {}) {
    this.id = makeId('track');
    this.name = name || 'Take';
    this.stemCategory = 'other'; // User-assigned export classification: instrument | vocal | other
    this.buffer = buffer || null; // AudioBuffer
    this.color = color || '#E8A33D';
    this.offsetSec = 0;
    this.trimStart = 0;
    this.trimEnd = buffer ? buffer.duration : 0;
    this.gain = 1;
    this.pan = 0;
    this.muted = false;
    this.solo = false;
    this.fadeIn = 0;
    this.fadeOut = 0;
    // Phase 1 (Core DAW timeline): which lane/row this clip lives on. A lane
    // can hold several clips end-to-end or overlapping, which is what makes
    // ripple editing, multi-clip lanes and lock/hide meaningful. Defaults to
    // the clip's own id so pre-Phase-1 projects (one clip == one row) still
    // load and behave exactly as before until clips are deliberately grouped
    // onto a shared lane.
    this.laneId = laneId || this.id;

    // --- Phase 2 (Professional Mixer) ---
    this.inputGain = 1;   // pre-fader trim
    this.outputGain = 1;  // post-fader trim (after pan, before bus/master)
    this.busId = null;    // group bus this track's main signal routes to; null = master
    this.sends = {};      // { [auxBusId]: level 0..1 } — FX sends, post-fader
    // Send tap position is stored separately so older projects that only
    // contain numeric `sends` keep their historical post-fader behaviour.
    this.sendModes = {};  // { [auxBusId]: 'pre' | 'post' }
    this.volumeAutomation = new AutomationLane('volume');
    this.panAutomation = new AutomationLane('pan');
    this.effectAutomation = {}; // { 'insertId:param': serialized AutomationLane }
    // Phase 3: insert effects chain — plain descriptors {type, params,
    // bypassed}, not live audio nodes (those are rebuilt by Mixer each
    // playback/render pass from these descriptors).
    this.inserts = [];
  }

  get duration() {
    return this.buffer ? Math.max(0, this.trimEnd - this.trimStart) : 0;
  }

  setBuffer(buffer) {
    this.buffer = buffer;
    this.trimStart = 0;
    this.trimEnd = buffer.duration;
  }

  // Returns a new AudioBuffer with trim + fades baked in — used for export
  // and for "apply trim" edits. Non-destructive to the original buffer
  // until the caller decides to commit it.
  renderTrimmedBuffer(ctx) {
    if (!this.buffer) return null;
    const sr = this.buffer.sampleRate;
    const startSample = Math.floor(this.trimStart * sr);
    const endSample = Math.floor(this.trimEnd * sr);
    const len = Math.max(0, endSample - startSample);
    const out = ctx.createBuffer(this.buffer.numberOfChannels, len, sr);
    for (let ch = 0; ch < this.buffer.numberOfChannels; ch++) {
      const src = this.buffer.getChannelData(ch).subarray(startSample, endSample);
      const dst = out.getChannelData(ch);
      dst.set(src);
      applyFade(dst, sr, this.fadeIn, this.fadeOut);
    }
    return out;
  }

  toJSON() {
    return {
      id: this.id, name: this.name, stemCategory: this.stemCategory, color: this.color, laneId: this.laneId,
      offsetSec: this.offsetSec, trimStart: this.trimStart, trimEnd: this.trimEnd,
      gain: this.gain, pan: this.pan, muted: this.muted, solo: this.solo,
      fadeIn: this.fadeIn, fadeOut: this.fadeOut,
      inputGain: this.inputGain, outputGain: this.outputGain,
      busId: this.busId, sends: this.sends, sendModes: this.sendModes, inserts: this.inserts,
      volumeAutomation: this.volumeAutomation.toJSON(),
      panAutomation: this.panAutomation.toJSON(),
      effectAutomation: Object.fromEntries(Object.entries(this.effectAutomation || {}).map(([key, lane]) => [key, lane.toJSON ? lane.toJSON() : lane]))
    };
  }

  // Object.assign(track, meta) restores plain-object automation data onto
  // volumeAutomation/panAutomation, which loses the AutomationLane methods
  // (valueAt/scheduleOnParam/etc). Call this right after that Object.assign
  // when loading a saved project to turn them back into real instances.
  restoreAutomation() {
    if (!['instrument', 'vocal', 'other'].includes(this.stemCategory)) this.stemCategory = 'other';
    if (!Array.isArray(this.inserts)) this.inserts = [];
    if (!this.effectAutomation || typeof this.effectAutomation !== 'object' || Array.isArray(this.effectAutomation)) this.effectAutomation = {};
    for (const [key, lane] of Object.entries(this.effectAutomation)) if (!(lane instanceof AutomationLane)) this.effectAutomation[key] = AutomationLane.fromJSON(lane);
    if (!this.sends || typeof this.sends !== 'object' || Array.isArray(this.sends)) this.sends = {};
    if (!this.sendModes || typeof this.sendModes !== 'object' || Array.isArray(this.sendModes)) this.sendModes = {};
    for (const busId of Object.keys(this.sends)) {
      if (this.sendModes[busId] !== 'pre' && this.sendModes[busId] !== 'post') this.sendModes[busId] = 'post';
    }
    if (this.volumeAutomation && !(this.volumeAutomation instanceof AutomationLane)) {
      this.volumeAutomation = AutomationLane.fromJSON(this.volumeAutomation);
    }
    if (this.panAutomation && !(this.panAutomation instanceof AutomationLane)) {
      this.panAutomation = AutomationLane.fromJSON(this.panAutomation);
    }
  }
}
