import { Track } from '../mixer/track.js';

// Copy/paste/duplicate for timeline clips. Cloning a Track never touches
// the underlying AudioBuffer (buffers are shared by reference — copies are
// just new trim/offset/gain windows into the same audio), so this stays
// fully non-destructive like the rest of the editing model.
export class ClipClipboard {
  constructor() {
    this.items = []; // array of plain clip snapshots
  }

  copy(clips) {
    this.items = clips.map((t) => ({
      name: t.name, buffer: t.buffer, color: t.color,
      trimStart: t.trimStart, trimEnd: t.trimEnd, gain: t.gain, pan: t.pan,
      fadeIn: t.fadeIn, fadeOut: t.fadeOut, offsetSec: t.offsetSec, laneId: t.laneId
    }));
    return this.items.length;
  }

  get hasContent() { return this.items.length > 0; }

  // Pastes the clipboard at `atSec`, preserving the relative spacing
  // between clips that were copied together. If targetLaneId is given, all
  // pasted clips land on that lane; otherwise each keeps its original lane.
  paste(atSec, targetLaneId = null) {
    if (!this.items.length) return [];
    const earliest = Math.min(...this.items.map((i) => i.offsetSec));
    return this.items.map((i) => {
      const clone = new Track({ name: `${i.name} copy`, buffer: i.buffer, color: i.color, laneId: targetLaneId || i.laneId });
      clone.trimStart = i.trimStart; clone.trimEnd = i.trimEnd;
      clone.gain = i.gain; clone.pan = i.pan;
      clone.fadeIn = i.fadeIn; clone.fadeOut = i.fadeOut;
      clone.offsetSec = Math.max(0, atSec + (i.offsetSec - earliest));
      return clone;
    });
  }
}

// Duplicate places the copy immediately after the original on the same
// lane, which is the common "hit duplicate to repeat this clip" workflow.
export function duplicateClip(track) {
  const clone = new Track({ name: `${track.name} copy`, buffer: track.buffer, color: track.color, laneId: track.laneId });
  clone.trimStart = track.trimStart; clone.trimEnd = track.trimEnd;
  clone.gain = track.gain; clone.pan = track.pan;
  clone.fadeIn = track.fadeIn; clone.fadeOut = track.fadeOut;
  clone.offsetSec = track.offsetSec + track.duration;
  return clone;
}
