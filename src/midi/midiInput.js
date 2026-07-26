// src/midi/midiInput.js
// Real Web MIDI API integration for hardware MIDI keyboards/controllers.
// Not available in Safari — callers should treat `isSupported()` as the
// gate and show a plain message instead of a fake "connected" state.

export function isSupported() {
  return typeof navigator !== 'undefined' && !!navigator.requestMIDIAccess;
}

export class MidiInputManager {
  constructor() {
    this.access = null;
    this.inputs = []; // [{id, name, input}]
    this.onNoteOn = null;   // (pitch, velocity0to1, inputName) => void
    this.onNoteOff = null;  // (pitch, inputName) => void
    this.onCC = null;       // (controller, value0to1, inputName) => void
    this._listeners = new Map();
  }

  async init() {
    if (!isSupported()) return false;
    this.access = await navigator.requestMIDIAccess({ sysex: false });
    this._refreshInputs();
    this.access.onstatechange = () => this._refreshInputs();
    return true;
  }

  _refreshInputs() {
    // Detach old listeners before rebuilding, so reconnecting a device
    // doesn't double-fire events.
    this._listeners.forEach((fn, input) => input.removeEventListener('midimessage', fn));
    this._listeners.clear();
    this.inputs = [];
    if (!this.access) return;
    for (const input of this.access.inputs.values()) {
      const handler = (evt) => this._handleMessage(evt, input.name || input.id);
      input.addEventListener('midimessage', handler);
      this._listeners.set(input, handler);
      this.inputs.push({ id: input.id, name: input.name || input.id, input });
    }
  }

  _handleMessage(evt, inputName) {
    const [status, d1, d2] = evt.data;
    const command = status & 0xf0;
    if (command === 0x90 && d2 > 0) {
      this.onNoteOn && this.onNoteOn(d1, d2 / 127, inputName);
    } else if (command === 0x80 || (command === 0x90 && d2 === 0)) {
      this.onNoteOff && this.onNoteOff(d1, inputName);
    } else if (command === 0xb0) {
      this.onCC && this.onCC(d1, d2 / 127, inputName);
    }
  }

  listInputs() {
    return this.inputs.map((i) => ({ id: i.id, name: i.name }));
  }
}
