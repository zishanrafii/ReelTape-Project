// src/plugins/examples/bellSynthPlugin.js
//
// Bundled example of an instrument plugin. The inharmonic partial ratios/
// amplitudes/decay times that give this its bell-like (rather than
// harmonic/organ-like) character are computed by run(args) below, which
// executes inside a real Worker sandbox (see ../sandbox/workerSandbox.js)
// with no access to window/DOM — genuinely isolated, not just labeled so.
//
// Honesty note (same policy as src/midi/instruments.js): the sandbox only
// covers computing the patch DATA. Building the actual oscillators has to
// happen on the main thread against the real AudioContext, same as every
// other instrument in Reeltape — the Web Audio API doesn't allow AudioNodes
// to be constructed anywhere else. What's genuinely sandboxed here is the
// plugin's own patch-definition logic, not the live audio graph.

// Executed inside the Worker. Must define a top-level run(args) — see
// sandbox/workerSandbox.js's harness contract.
const BELL_WORKER_SOURCE = `
function run(args) {
  // Classic non-integer partial ratios approximate a small bell/glass
  // tone (real handbells/tubular bells have similarly inharmonic, non-
  // integer overtone series — this is a simplified, hand-picked set, not
  // a measured recording).
  const ratios = [1.0, 1.79, 2.76, 3.71, 4.92, 6.15];
  const amps = ratios.map((r) => 1 / Math.pow(r, 1.15));
  const decays = ratios.map((r, i) => 0.6 + i * 0.35);
  return { ratios, amps, decays };
}
`;

function buildBellVoice(ctx, dest, patchData) {
  const active = new Map();
  return {
    noteOn(note, velocity = 0.8, atTime = null) {
      const t0 = atTime ?? ctx.currentTime;
      const fundamental = 440 * Math.pow(2, (note - 69) / 12);
      const voiceGain = ctx.createGain();
      voiceGain.connect(dest);
      const oscs = [];
      patchData.ratios.forEach((ratio, i) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = fundamental * ratio;
        const partialGain = ctx.createGain();
        const peak = Math.max(patchData.amps[i] * velocity * 0.5, 0.0001);
        const decay = patchData.decays[i];
        partialGain.gain.setValueAtTime(0.0001, t0);
        partialGain.gain.exponentialRampToValueAtTime(peak, t0 + 0.005);
        partialGain.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
        osc.connect(partialGain).connect(voiceGain);
        osc.start(t0);
        osc.stop(t0 + decay + 0.05);
        oscs.push(osc);
      });
      active.set(note, { oscs });
    },
    // Bell tones are naturally decaying rather than sustained — the
    // exponential decay ramps scheduled at noteOn already model that, so
    // noteOff just stops tracking the voice rather than forcing a cutoff.
    noteOff(note) {
      active.delete(note);
    },
    allNotesOff() {
      active.forEach(({ oscs }) => oscs.forEach((o) => { try { o.stop(); } catch { /* already stopped */ } }));
      active.clear();
    }
  };
}

export const bellSynthPlugin = {
  id: 'bellSynthPlugin',
  type: 'instrument',
  name: 'Glass Bell (plugin)',
  version: '1.0.0',
  author: 'Reeltape examples',
  description: 'Additive bell/glass tone. Inharmonic partial data is computed in a sandboxed Worker, then synthesized with real oscillators.',
  builtin: true,
  sandboxedPatch: {
    workerSource: BELL_WORKER_SOURCE,
    build: buildBellVoice
  }
};
