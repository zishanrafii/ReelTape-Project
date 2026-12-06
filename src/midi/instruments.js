// src/midi/instruments.js
//
// Phase 4 (MIDI Studio) — instrument engine.
//
// Honesty note (same policy as the rest of Reeltape, see README §1):
// these are REAL subtractive/additive synth voices built from native
// Web Audio nodes (OscillatorNode, BiquadFilterNode, GainNode envelopes).
// "Bass", "Guitar" and "Orchestra" are genuine synthesized instrument
// *patches* tuned to sound like those instrument families — they are NOT
// sampled/multi-velocity recordings of a real bass/guitar/orchestra. If you
// want sampled realism, load your own multi-samples into the Sampler
// (src/midi/sampler.js) instead, which plays back real recorded audio.

export function midiToFreq(note) {
  return 440 * Math.pow(2, (note - 69) / 12);
}

export function midiToName(note) {
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const octave = Math.floor(note / 12) - 1;
  return `${NAMES[note % 12]}${octave}`;
}

// A Voice is one sounding note. Every instrument's noteOn() returns a Voice
// so the caller (MidiEngine) can noteOff() / stopNow() it later.
class Voice {
  constructor({ stopNow, release }) {
    this.stopNow = stopNow;
    this.release = release;
    this.released = false;
  }
}

// ---------- ADSR helper ----------
// Schedules a real AudioParam envelope on `gainParam` starting at `t0`.
// Returns a function releaseAt(tRelease) that schedules the release stage,
// and the total "safe to disconnect" time is releaseAt's return value.
function scheduleADSR(gainParam, t0, { attack = 0.005, decay = 0.08, sustain = 0.7, release = 0.15 }, peak = 1) {
  gainParam.cancelScheduledValues(t0);
  gainParam.setValueAtTime(0.0001, t0);
  gainParam.exponentialRampToValueAtTime(Math.max(peak, 0.0001), t0 + Math.max(attack, 0.001));
  gainParam.exponentialRampToValueAtTime(Math.max(peak * sustain, 0.0001), t0 + attack + Math.max(decay, 0.001));
  return function releaseAt(tRelease) {
    const attackTime = Math.max(attack, 0.001);
    const decayTime = Math.max(decay, 0.001);
    const heldTime = Math.max(tRelease, t0);
    const elapsed = heldTime - t0;
    let level = 0.0001;
    if (elapsed < attackTime) {
      level = 0.0001 * Math.pow(Math.max(peak, 0.0001) / 0.0001, Math.max(0, elapsed) / attackTime);
    } else if (elapsed < attackTime + decayTime) {
      const progress = (elapsed - attackTime) / decayTime;
      level = Math.max(0.0001, peak * Math.pow(Math.max(sustain, 0.0001), progress));
    } else {
      level = Math.max(0.0001, peak * sustain);
    }
    gainParam.cancelScheduledValues(heldTime);
    gainParam.setValueAtTime(level, heldTime);
    gainParam.exponentialRampToValueAtTime(0.0001, heldTime + Math.max(release, 0.01));
    return heldTime + Math.max(release, 0.01) + 0.05;
  };
}

// ---------- Base: simple subtractive synth voice ----------
// waveShape: oscillator type ('sine'|'sawtooth'|'square'|'triangle')
// detuneVoices: number of unison oscillators (>1 = thicker patch, used by
// Orchestra/Guitar presets), each slightly detuned.
function makeOscVoice(ctx, dest, note, velocity, {
  wave = 'sawtooth', envelope = { attack: 0.01, decay: 0.1, sustain: 0.7, release: 0.2 },
  filterHz = 4000, filterQ = 0.7, detuneVoices = 1, detuneCents = 8, gainTrim = 0.5, atTime = null
} = {}) {
  const t0 = atTime ?? ctx.currentTime;
  const freq = midiToFreq(note);
  const vGain = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = filterHz;
  filter.Q.value = filterQ;
  vGain.connect(filter);
  filter.connect(dest);

  const oscs = [];
  const n = Math.max(1, detuneVoices);
  for (let i = 0; i < n; i++) {
    const osc = ctx.createOscillator();
    osc.type = wave;
    osc.frequency.value = freq;
    if (n > 1) {
      const spread = (i / (n - 1)) * 2 - 1; // -1..1
      osc.detune.value = spread * detuneCents;
    }
    osc.connect(vGain);
    osc.start(t0);
    oscs.push(osc);
  }

  const peak = gainTrim * (0.4 + 0.6 * velocity);
  const releaseAt = scheduleADSR(vGain.gain, t0, envelope, peak);

  let stopped = false;
  function stopAt(t) {
    if (stopped) return;
    stopped = true;
    oscs.forEach((o) => { try { o.stop(t + 0.05); } catch (e) { /* already stopped */ } });
    setTimeout(() => { oscs.forEach((o) => o.disconnect()); vGain.disconnect(); filter.disconnect(); }, Math.max(0, (t - ctx.currentTime) + 0.2) * 1000);
  }

  const voice = new Voice({
    stopNow: () => stopAt(ctx.currentTime),
    release: (tRelease) => {
      const tEnd = releaseAt(tRelease);
      stopAt(tEnd);
      return tEnd;
    }
  });
  return voice;
}

// ---------- Karplus-Strong plucked string (real physical-modeling synthesis,
// used for the Guitar preset) ----------
function makePluckVoice(ctx, dest, note, velocity, { damping = 0.5, brightness = 0.5, atTime = null } = {}) {
  const t0 = atTime ?? ctx.currentTime;
  const freq = midiToFreq(note);
  const sr = ctx.sampleRate;
  const bufLen = Math.max(2, Math.round(sr / freq));
  const noiseBuf = ctx.createBuffer(1, bufLen, sr);
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;

  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;

  // Feedback delay-line comb filter approximating a plucked string's decay —
  // a real (simplified) Karplus-Strong loop built from native nodes. A
  // feedback cycle through a DelayNode needs its delay to stay comfortably
  // above one render quantum (~128 samples) or the loop becomes numerically
  // unstable — audibly a harsh glitch on the note that triggers it, and it
  // can leave the loop circulating invalid energy that mutes notes played
  // afterward. High notes need a short delay (delay = 1/freq), so above
  // roughly B5 that floor gets hit — the note's pitch shifts very slightly
  // flat rather than glitching, the same trade-off basic Karplus-Strong
  // implementations make for very high pitches.
  const minSafeDelay = 48 / sr;
  const delay = ctx.createDelay(1);
  delay.delayTime.value = Math.max(1 / freq, minSafeDelay);
  const feedback = ctx.createGain();
  feedback.gain.value = 0.9 - damping * 0.15; // kept comfortably under 1 for guaranteed decay
  const damp = ctx.createBiquadFilter();
  damp.type = 'lowpass';
  damp.frequency.value = 800 + brightness * 4000;

  // Hard safety limiter: clamps whatever reaches it to [-1, 1] no matter
  // what the loop above does. This is what actually protects later notes —
  // even if the comb loop above ever overshoots, it can't push an extreme
  // or invalid value into the shared master bus and mute everything after it.
  const limiter = ctx.createWaveShaper();
  limiter.curve = new Float32Array([-1, 0, 1]);

  const outGain = ctx.createGain();
  outGain.gain.value = 0.0001;

  src.connect(delay);
  delay.connect(damp);
  damp.connect(feedback);
  feedback.connect(delay);
  damp.connect(limiter);
  limiter.connect(outGain);
  outGain.connect(dest);

  src.start(t0);
  src.stop(t0 + 0.02); // one burst of noise excites the comb loop

  const peak = 0.7 * (0.4 + 0.6 * velocity);
  outGain.gain.setValueAtTime(0.0001, t0);
  outGain.gain.exponentialRampToValueAtTime(peak, t0 + 0.005);
  outGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.2 - damping * 1.5);

  let stopped = false;
  function stopAt(t) {
    if (stopped) return;
    stopped = true;
    outGain.gain.cancelScheduledValues(t);
    outGain.gain.setValueAtTime(Math.max(outGain.gain.value, 0.0001), t);
    outGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    setTimeout(() => { try { src.disconnect(); delay.disconnect(); feedback.disconnect(); damp.disconnect(); limiter.disconnect(); outGain.disconnect(); } catch (e) {} }, ((t - ctx.currentTime) + 0.4) * 1000);
  }
  return new Voice({
    stopNow: () => stopAt(ctx.currentTime),
    release: (tRelease) => { stopAt(tRelease); return tRelease + 0.3; }
  });
}

// ---------- Instrument presets ----------
// Each preset is a factory: (ctx, destinationNode) => { noteOn, noteOff, allNotesOff, output }
// `destinationNode` is whatever this instrument should feed into — in
// practice the MidiEngine passes an OfflineAudioContext/AudioContext
// destination gain node so the instrument's audio ends up wherever the
// caller wants (live monitoring, or a bounce buffer that becomes a Mixer
// Track — see midiEngine.js bounceClipToBuffer()).
export const INSTRUMENT_PRESETS = {
  synth: {
    label: 'Virtual Synth',
    make(ctx, dest, opts = {}) {
      const active = new Map();
      return {
        noteOn(note, velocity = 0.9, atTime = null) {
          const v = makeOscVoice(ctx, dest, note, velocity, {
            wave: opts.wave || 'sawtooth',
            envelope: opts.envelope || { attack: 0.005, decay: 0.12, sustain: 0.65, release: 0.25 },
            filterHz: opts.filterHz ?? 3500, detuneVoices: 1, gainTrim: 0.5, atTime
          });
          if (!active.has(note)) active.set(note, []);
          active.get(note).push(v);
        },
        noteOff(note, tRelease) {
          const voices = active.get(note);
          // MIDI note-off releases one matching voice (FIFO), preserving
          // repeated same-pitch notes that overlap in time.
          const v = voices && voices.shift();
          if (v) v.release(tRelease ?? ctx.currentTime);
          if (voices && voices.length === 0) active.delete(note);
        },
        allNotesOff() { active.forEach((voices) => voices.forEach((v) => v.stopNow())); active.clear(); }
      };
    }
  },
  bass: {
    label: 'Bass',
    make(ctx, dest) {
      const active = new Map();
      return {
        noteOn(note, velocity = 0.9, atTime = null) {
          const v = makeOscVoice(ctx, dest, Math.min(note, 60), velocity, {
            wave: 'triangle',
            envelope: { attack: 0.005, decay: 0.15, sustain: 0.85, release: 0.18 },
            filterHz: 900, filterQ: 1.1, detuneVoices: 1, gainTrim: 0.8, atTime
          });
          if (!active.has(note)) active.set(note, []);
          active.get(note).push(v);
        },
        noteOff(note, tRelease) {
          const voices = active.get(note);
          // MIDI note-off releases one matching voice (FIFO), preserving
          // repeated same-pitch notes that overlap in time.
          const v = voices && voices.shift();
          if (v) v.release(tRelease ?? ctx.currentTime);
          if (voices && voices.length === 0) active.delete(note);
        },
        allNotesOff() { active.forEach((voices) => voices.forEach((v) => v.stopNow())); active.clear(); }
      };
    }
  },
  guitar: {
    label: 'Guitar (plucked string)',
    make(ctx, dest) {
      const active = new Map();
      return {
        noteOn(note, velocity = 0.9, atTime = null) {
          const v = makePluckVoice(ctx, dest, note, velocity, { damping: 0.45, brightness: 0.55, atTime });
          if (!active.has(note)) active.set(note, []);
          active.get(note).push(v);
        },
        noteOff(note, tRelease) {
          const voices = active.get(note);
          // MIDI note-off releases one matching voice (FIFO), preserving
          // repeated same-pitch notes that overlap in time.
          const v = voices && voices.shift();
          if (v) v.release(tRelease ?? ctx.currentTime);
          if (voices && voices.length === 0) active.delete(note);
        },
        allNotesOff() { active.forEach((voices) => voices.forEach((v) => v.stopNow())); active.clear(); }
      };
    }
  },
  orchestra: {
    label: 'Orchestra (string pad)',
    make(ctx, dest) {
      const active = new Map();
      return {
        noteOn(note, velocity = 0.8, atTime = null) {
          const v = makeOscVoice(ctx, dest, note, velocity, {
            wave: 'sawtooth',
            envelope: { attack: 0.35, decay: 0.3, sustain: 0.8, release: 0.9 },
            filterHz: 2200, filterQ: 0.5, detuneVoices: 5, detuneCents: 10, gainTrim: 0.32, atTime
          });
          if (!active.has(note)) active.set(note, []);
          active.get(note).push(v);
        },
        noteOff(note, tRelease) {
          const voices = active.get(note);
          // MIDI note-off releases one matching voice (FIFO), preserving
          // repeated same-pitch notes that overlap in time.
          const v = voices && voices.shift();
          if (v) v.release(tRelease ?? ctx.currentTime);
          if (voices && voices.length === 0) active.delete(note);
        },
        allNotesOff() { active.forEach((voices) => voices.forEach((v) => v.stopNow())); active.clear(); }
      };
    }
  }
};

export function listInstrumentPresets() {
  return Object.entries(INSTRUMENT_PRESETS).map(([id, p]) => ({ id, label: p.label }));
}

export function createInstrument(presetId, ctx, dest, opts) {
  const preset = INSTRUMENT_PRESETS[presetId] || INSTRUMENT_PRESETS.synth;
  return preset.make(ctx, dest, opts);
}
