// src/midi/pianoRoll.js
// Canvas-based Piano Roll editor bound to a MidiClip. Real interactive
// editing: click-drag empty space to draw a note, drag a note body to move
// it, drag its right edge to resize, right-click (or the trash tool) to
// delete, and a velocity lane underneath for per-note velocity editing.

const LOW_NOTE = 36; // C2
const HIGH_NOTE = 96; // C7
const ROW_COUNT = HIGH_NOTE - LOW_NOTE + 1;
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

export class PianoRollEditor {
  constructor(canvas, velocityCanvas, clip) {
    this.canvas = canvas;
    this.velocityCanvas = velocityCanvas;
    this.clip = clip;
    this.ctx2d = canvas.getContext('2d');
    this.vctx = velocityCanvas ? velocityCanvas.getContext('2d') : null;
    this.pxPerBeat = 40;
    this.rowHeight = 14;
    this.scrollY = (HIGH_NOTE - 72) * this.rowHeight; // default view around middle C+
    this.tool = 'draw'; // 'draw' | 'erase'
    this.snap = 0.25; // beats (16th notes)
    this.playheadBeat = null;
    this.selectedNoteId = null;
    this.onChange = null; // callback(clip) after any edit

    this._drag = null;
    this._bindEvents();
    this.render();
  }

  setClip(clip) { this.clip = clip; this.selectedNoteId = null; this.render(); }
  setTool(tool) { this.tool = tool; }
  setPlayhead(beat) { this.playheadBeat = beat; this.render(); }

  _beatToX(beat) { return beat * this.pxPerBeat; }
  _xToBeat(x) { return x / this.pxPerBeat; }
  _noteToY(note) { return (HIGH_NOTE - note) * this.rowHeight - this.scrollY; }
  _yToNote(y) { return HIGH_NOTE - Math.floor((y + this.scrollY) / this.rowHeight); }
  _snapBeat(b) { return Math.round(b / this.snap) * this.snap; }

  _resize() {
    const width = Math.max(this.canvas.clientWidth, this.clip.lengthBeats * this.pxPerBeat);
    const height = ROW_COUNT * this.rowHeight;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== Math.min(height, this.canvas.clientHeight || height)) {
      this.canvas.height = this.canvas.clientHeight || height;
    }
    if (this.velocityCanvas) {
      this.velocityCanvas.width = width;
    }
  }

  render() {
    this._resize();
    const ctx = this.ctx2d;
    const w = this.canvas.width, h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Row backgrounds (shade black-key rows like a real piano roll)
    for (let note = LOW_NOTE; note <= HIGH_NOTE; note++) {
      const y = this._noteToY(note);
      if (y < -this.rowHeight || y > h) continue;
      ctx.fillStyle = BLACK_KEYS.has(note % 12) ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.02)';
      ctx.fillRect(0, y, w, this.rowHeight);
    }

    // Beat grid lines, heavier every 4 beats (bar line)
    const totalBeats = Math.max(this.clip.lengthBeats, w / this.pxPerBeat);
    for (let b = 0; b <= totalBeats; b += 1) {
      const x = this._beatToX(b);
      ctx.strokeStyle = (b % 4 === 0) ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.08)';
      ctx.lineWidth = (b % 4 === 0) ? 1.5 : 1;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }

    // Notes
    this.clip.notes.forEach((n) => {
      const x = this._beatToX(n.startBeat);
      const y = this._noteToY(n.pitch);
      const width = Math.max(4, this._beatToX(n.durationBeats));
      const selected = n.id === this.selectedNoteId;
      ctx.fillStyle = selected ? '#ffd166' : this.clip.color || '#6FA8DC';
      ctx.globalAlpha = 0.5 + n.velocity * 0.5;
      ctx.fillRect(x, y + 1, width - 1, this.rowHeight - 2);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(0,0,0,0.4)';
      ctx.strokeRect(x, y + 1, width - 1, this.rowHeight - 2);
    });

    // Playhead
    if (this.playheadBeat != null) {
      const x = this._beatToX(this.playheadBeat);
      ctx.strokeStyle = '#ff5555';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }

    this._renderVelocityLane();
  }

  _renderVelocityLane() {
    if (!this.vctx) return;
    const ctx = this.vctx;
    const w = this.velocityCanvas.width, h = this.velocityCanvas.clientHeight || 60;
    this.velocityCanvas.height = h;
    ctx.clearRect(0, 0, w, h);
    this.clip.notes.forEach((n) => {
      const x = this._beatToX(n.startBeat);
      const barH = n.velocity * h;
      ctx.fillStyle = n.id === this.selectedNoteId ? '#ffd166' : (this.clip.color || '#6FA8DC');
      ctx.fillRect(x, h - barH, 4, barH);
    });
  }

  _noteAt(beat, note) {
    return this.clip.notes.find((n) => note === n.pitch && beat >= n.startBeat && beat <= n.startBeat + n.durationBeats);
  }

  _bindEvents() {
    this.canvas.addEventListener('mousedown', (e) => this._onDown(e));
    window.addEventListener('mousemove', (e) => this._onMove(e));
    window.addEventListener('mouseup', () => this._onUp());
    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const beat = this._xToBeat(e.clientX - rect.left);
      const note = this._yToNote(e.clientY - rect.top);
      const hit = this._noteAt(beat, note);
      if (hit) { this.clip.removeNote(hit.id); this.render(); this.onChange && this.onChange(this.clip); }
    });
    if (this.velocityCanvas) {
      this.velocityCanvas.addEventListener('mousedown', (e) => this._onVelocityDrag(e));
      this.velocityCanvas.addEventListener('mousemove', (e) => { if (e.buttons === 1) this._onVelocityDrag(e); });
    }
  }

  _onVelocityDrag(e) {
    const rect = this.velocityCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const h = rect.height;
    const y = Math.max(0, Math.min(h, e.clientY - rect.top));
    const beat = this._xToBeat(x);
    // find nearest note whose start is within half a beat
    let best = null, bestDist = Infinity;
    this.clip.notes.forEach((n) => {
      const d = Math.abs(n.startBeat - beat);
      if (d < bestDist) { bestDist = d; best = n; }
    });
    if (best && bestDist < 1) {
      best.velocity = Math.max(0.05, Math.min(1, 1 - y / h));
      this.selectedNoteId = best.id;
      this.render();
      this.onChange && this.onChange(this.clip);
    }
  }

  _onDown(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const beat = this._xToBeat(x);
    const note = this._yToNote(y);
    const hit = this._noteAt(beat, note);

    if (this.tool === 'erase') {
      if (hit) { this.clip.removeNote(hit.id); this.render(); this.onChange && this.onChange(this.clip); }
      return;
    }

    if (hit) {
      const noteEndX = this._beatToX(hit.startBeat + hit.durationBeats);
      const nearRightEdge = Math.abs(x - noteEndX) < 6;
      this.selectedNoteId = hit.id;
      this._drag = nearRightEdge
        ? { mode: 'resize', note: hit, startX: x }
        : { mode: 'move', note: hit, startX: x, startY: y, origStart: hit.startBeat, origPitch: hit.pitch };
    } else {
      const startBeat = this._snapBeat(beat);
      const newNote = this.clip.addNote({ pitch: note, velocity: 0.85, startBeat, durationBeats: this.snap * 2 });
      this.selectedNoteId = newNote.id;
      this._drag = { mode: 'resize', note: newNote, startX: this._beatToX(startBeat + newNote.durationBeats) };
      this.onChange && this.onChange(this.clip);
    }
    this.render();
  }

  _onMove(e) {
    if (!this._drag) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const { mode, note } = this._drag;
    if (mode === 'move') {
      const deltaBeats = this._xToBeat(x) - this._xToBeat(this._drag.startX);
      const deltaNote = this._yToNote(y) - this._yToNote(this._drag.startY);
      note.startBeat = Math.max(0, this._snapBeat(this._drag.origStart + deltaBeats));
      note.pitch = Math.max(LOW_NOTE, Math.min(HIGH_NOTE, this._drag.origPitch + deltaNote));
    } else if (mode === 'resize') {
      const beat = this._xToBeat(x);
      note.durationBeats = Math.max(this.snap, this._snapBeat(beat - note.startBeat));
    }
    this.render();
  }

  _onUp() {
    if (this._drag) { this.onChange && this.onChange(this.clip); }
    this._drag = null;
  }
}
