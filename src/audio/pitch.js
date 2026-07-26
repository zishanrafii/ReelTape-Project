// Pitch shifting in-browser without a library is limited to what the Web
// Audio API exposes natively: AudioBufferSourceNode.playbackRate / detune.
// That changes pitch AND speed together (like a tape) — true independent
// time-stretch/pitch-shift needs a phase-vocoder, which we don't fake here.
// This module offers the honest "tape-style" version, used for the
// Pitch knob and the chipmunk/deep presets.
export function semitonesToPlaybackRate(semitones) {
  return Math.pow(2, semitones / 12);
}

export function applyPitchToSourceNode(sourceNode, semitones) {
  if (sourceNode.detune) {
    sourceNode.detune.value = semitones * 100; // cents
  } else {
    sourceNode.playbackRate.value = semitonesToPlaybackRate(semitones);
  }
}
