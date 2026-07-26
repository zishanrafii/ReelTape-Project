// src/midi/keyboardUI.js
// Renders a playable on-screen piano keyboard into a container element.
// Mouse/touch presses call onNoteOn/onNoteOff; a QWERTY row is also mapped
// to notes (like most DAWs' "computer keyboard as MIDI input" fallback) so
// this is usable without any hardware or touch device.

const WHITE_STEPS = [0, 2, 4, 5, 7, 9, 11]; // semitone offsets of white keys within an octave
const BLACK_AFTER = { 0: 1, 2: 3, 5: 6, 7: 8, 9: 10 }; // white-key index -> black key semitone offset

// QWERTY row -> semitone offset from the keyboard's base note (2 octaves).
const KEY_MAP = {
  'z': 0, 's': 1, 'x': 2, 'd': 3, 'c': 4, 'v': 5, 'g': 6, 'b': 7, 'h': 8, 'n': 9, 'j': 10, 'm': 11,
  'q': 12, '2': 13, 'w': 14, '3': 15, 'e': 16, 'r': 17, '5': 18, 't': 19, '6': 20, 'y': 21, '7': 22, 'u': 23
};

export class PianoKeyboardUI {
  constructor(container, { baseNote = 48, octaves = 3 } = {}) {
    this.container = container;
    this.baseNote = baseNote;
    this.octaves = octaves;
    this.onNoteOn = null;
    this.onNoteOff = null;
    this._down = new Set();
    this._render();
    this._bindComputerKeyboard();
  }

  setBaseNote(n) { this.baseNote = n; this._render(); }

  _render() {
    this.container.innerHTML = '';
    this.container.classList.add('piano-keyboard');
    const whiteKeys = [];
    for (let o = 0; o < this.octaves; o++) {
      WHITE_STEPS.forEach((step) => whiteKeys.push(this.baseNote + o * 12 + step));
    }
    const whiteWidth = 100 / whiteKeys.length;

    whiteKeys.forEach((note, i) => {
      const key = document.createElement('div');
      key.className = 'pk-white';
      key.style.left = `${i * whiteWidth}%`;
      key.style.width = `${whiteWidth}%`;
      key.dataset.note = String(note);
      this._bindKeyEvents(key, note);
      this.container.appendChild(key);
    });

    for (let o = 0; o < this.octaves; o++) {
      Object.entries(BLACK_AFTER).forEach(([whiteIdxInOctave, semitone]) => {
        const globalWhiteIdx = o * 7 + Number(whiteIdxInOctave);
        const note = this.baseNote + o * 12 + semitone;
        const key = document.createElement('div');
        key.className = 'pk-black';
        key.style.left = `${(globalWhiteIdx + 1) * whiteWidth - whiteWidth * 0.3}%`;
        key.style.width = `${whiteWidth * 0.6}%`;
        key.dataset.note = String(note);
        this._bindKeyEvents(key, note);
        this.container.appendChild(key);
      });
    }
  }

  _bindKeyEvents(el, note) {
    const press = (e) => { e.preventDefault(); this._press(note); el.classList.add('active'); };
    const release = () => { this._release(note); el.classList.remove('active'); };
    el.addEventListener('mousedown', press);
    el.addEventListener('touchstart', press, { passive: false });
    el.addEventListener('mouseup', release);
    el.addEventListener('mouseleave', release);
    el.addEventListener('touchend', release);
  }

  _press(note, velocity = 0.9) {
    if (this._down.has(note)) return;
    this._down.add(note);
    this.onNoteOn && this.onNoteOn(note, velocity);
  }

  _release(note) {
    if (!this._down.has(note)) return;
    this._down.delete(note);
    this.onNoteOff && this.onNoteOff(note);
    const el = this.container.querySelector(`[data-note="${note}"]`);
    if (el) el.classList.remove('active');
  }

  _bindComputerKeyboard() {
    this._keydownHandler = (e) => {
      if (e.repeat) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const semitone = KEY_MAP[e.key.toLowerCase()];
      if (semitone === undefined) return;
      this._press(this.baseNote + semitone);
    };
    this._keyupHandler = (e) => {
      const semitone = KEY_MAP[e.key.toLowerCase()];
      if (semitone === undefined) return;
      this._release(this.baseNote + semitone);
    };
    window.addEventListener('keydown', this._keydownHandler);
    window.addEventListener('keyup', this._keyupHandler);
  }

  destroy() {
    window.removeEventListener('keydown', this._keydownHandler);
    window.removeEventListener('keyup', this._keyupHandler);
  }
}
