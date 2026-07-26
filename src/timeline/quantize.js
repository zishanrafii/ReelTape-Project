import { gridSec } from './ruler.js';

// Quantize is a deliberate one-shot command (unlike snap-to-grid, which only
// affects live dragging): it snaps every selected clip's start position to
// the nearest grid line for the given BPM and note division right now.
// Returns how many clips were actually moved, for UI feedback.
export function quantizeClips(clips, bpm, division = 1) {
  const step = gridSec(bpm, division);
  let moved = 0;
  clips.forEach((clip) => {
    const snapped = Math.max(0, Math.round(clip.offsetSec / step) * step);
    if (Math.abs(snapped - clip.offsetSec) > 1e-4) moved++;
    clip.offsetSec = snapped;
  });
  return moved;
}
