import { makeId } from '../utils/id.js';

// A Bus is a channel that sits between tracks and the master output.
// type 'group'  -> tracks route their main (post-fader) signal here instead
//                  of straight to master, e.g. "Drums", "Vocals".
// type 'aux'    -> tracks additionally *send* a portion of their signal here
//                  (FX send/return), e.g. a shared reverb or delay bus.
// The real Web Audio GainNode for a bus is (re)built by Mixer at playback
// time (Web Audio nodes are one-shot per playback), so this class only
// holds the persistent state + serialization; Mixer reads gainValue/muted
// /solo to build the live graph each time it plays or renders.
export class Bus {
  constructor({ name, color, type = 'aux' } = {}) {
    this.id = makeId('bus');
    this.name = name || (type === 'group' ? 'Group' : 'Aux Bus');
    this.color = color || '#4FA3D1';
    this.type = type;
    this.gainValue = 1;
    this.muted = false;
    this.solo = false;
    // Phase 3: insert effects — plain descriptors, rebuilt live by Mixer.
    this.inserts = [];
  }

  toJSON() {
    return {
      id: this.id, name: this.name, color: this.color, type: this.type,
      gainValue: this.gainValue, muted: this.muted, solo: this.solo, inserts: this.inserts
    };
  }

  static fromJSON(data) {
    const bus = new Bus(data);
    Object.assign(bus, data);
    if (!Array.isArray(bus.inserts)) bus.inserts = [];
    return bus;
  }
}
