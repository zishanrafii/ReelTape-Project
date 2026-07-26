// Ripple editing: when a clip on a lane is trimmed, split, deleted or moved
// and ripple mode is on, every other clip on that same lane that starts
// after the edit point shifts by the same delta, so downstream material
// keeps its relative spacing instead of leaving (or closing) a gap.
export function rippleShiftLane(tracks, laneId, afterSec, deltaSec, excludeId = null) {
  if (!deltaSec) return;
  tracks
    .filter((t) => t.laneId === laneId && t.id !== excludeId && t.offsetSec >= afterSec - 1e-6)
    .forEach((t) => { t.offsetSec = Math.max(0, t.offsetSec + deltaSec); });
}

// Ripple-aware delete: removes a clip and, if ripple is on, closes the gap
// it left by pulling every later clip on the same lane back by the clip's
// duration.
export function rippleDelete(mixer, track, rippleOn) {
  const laneId = track.laneId;
  const start = track.offsetSec;
  const dur = track.duration;
  mixer.removeTrack(track.id);
  if (rippleOn) rippleShiftLane(mixer.tracks, laneId, start + dur, -dur);
}
