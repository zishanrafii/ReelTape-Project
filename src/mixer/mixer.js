import { Track } from './track.js';
import { Bus } from './bus.js';
import { ChannelMeter } from './meter.js';
import { buildEffectChain } from '../effects/index.js';
import { getAudioLatencyInfo, estimateSessionLoad, analyzeBufferClipping } from './reliability.js';

// Keep send-mode interpretation in one place so live playback and offline
// rendering cannot drift. Unknown/legacy values intentionally mean post-fader.
export function resolveSendMode(track, busId) {
  return track?.sendModes?.[busId] === 'pre' ? 'pre' : 'post';
}

// Mixer owns the list of Tracks and Buses and drives synchronized playback
// of all of them against the shared AudioContext, plus offline mixdown
// rendering (used by export/).
//
// Signal path per track during playback:
//   source -> inputGain -> [insert FX chain] -> fader(gain, automatable)
//     -> pan(automatable) -> [tap: track meter]
//     -> outputGain -> (group bus or master)
//     -> sendGain(s) -> aux bus(es)                      [FX sends]
//
// Buses (group + aux) each get their own insert chain + fader + meter and
// feed master:
//   bus input sum -> [insert FX chain] -> busGain(fader) -> [tap: bus meter] -> master
//
// Automation (volume/pan) is scheduled as real AudioParam ramps at the
// moment playback starts (or is live-rescheduled), so it is sample-accurate
// and never touches the underlying audio buffer — fully non-destructive.
// Insert effects (Phase 3) are rebuilt from each Track/Bus's plain `inserts`
// descriptors every time playback starts or a mixdown is rendered.
export class Mixer {
  constructor(ctx) {
    this.ctx = ctx;
    this.tracks = [];
    this.buses = []; // Bus[] — group + aux channels (Phase 2)
    this.master = ctx.createGain();
    this.masterMeter = new ChannelMeter(ctx);
    this.master.connect(this.masterMeter.input());
    this.master.connect(ctx.destination);
    this._playing = false;
    this._activeSources = [];
    this._busNodes = new Map(); // busId -> { inputSum, gainNode, meter, insertInstances }
    this._trackMeters = new Map(); // trackId -> meter (live while playing)
    this._playStartedAtCtxTime = 0;
    this._playStartedAtTimelineSec = 0;
    // Phase 3 (Task 4): called as (skippedEffects, phase) when an insert effect could not be built
    // (plugin disabled/missing/failing) and was skipped, phase = 'play' | 'render'. The app uses it
    // to warn the user. Descriptors are never modified, so nothing is lost from the project.
    this.onEffectsSkipped = null;
    this.onRoutingIssues = null;
    this._skipBuf = [];
  }

  _collectSkipped(buf, kind, owner, chain) {
    (chain.skipped || []).forEach((s) => buf.push({
      ...s, ownerKind: kind, ownerId: owner.id, ownerName: owner.name || (kind === 'bus' ? 'Bus' : 'Track')
    }));
  }

  _reportSkipped(buf, phase) {
    if (!buf.length) return;
    if (typeof this.onEffectsSkipped !== 'function') { console.warn('Effects skipped (no listener):', buf); return; }
    try { this.onEffectsSkipped(buf, phase); } catch (e) { console.error('onEffectsSkipped listener failed', e); }
  }

  // ---------- Tracks ----------
  addTrack(track) {
    this.tracks.push(track);
    return track;
  }

  removeTrack(id) {
    this.tracks = this.tracks.filter((t) => t.id !== id);
    this._trackMeters.delete(id);
  }

  getTrack(id) {
    return this.tracks.find((t) => t.id === id);
  }

  get totalDuration() {
    return this.tracks.reduce((max, t) => Math.max(max, t.offsetSec + t.duration), 0);
  }

  // ---------- Buses ----------
  addBus({ name, color, type = 'aux' } = {}) {
    const bus = new Bus({ name, color, type });
    this.buses.push(bus);
    return bus;
  }

  removeBus(id) {
    this.buses = this.buses.filter((b) => b.id !== id);
    this._busNodes.delete(id);
    // Any track routed to (group) or sending to (aux) this bus falls back to master.
    this.tracks.forEach((t) => {
      if (t.busId === id) t.busId = null;
      if (t.sends[id] != null) delete t.sends[id];
      if (t.sendModes?.[id] != null) delete t.sendModes[id];
    });
  }

  getBus(id) {
    return this.buses.find((b) => b.id === id);
  }

  // Validate the supported routing topology. Tracks may feed one group bus
  // or Master, and may send only to aux buses. Buses feed Master only, so
  // bus-to-bus cycles/feedback are not representable in this engine.
  validateRouting() {
    const issues = [];
    const busIds = new Set();
    this.buses.forEach((bus) => {
      if (busIds.has(bus.id)) issues.push({ code: 'duplicate-bus-id', busId: bus.id });
      busIds.add(bus.id);
      if (bus.type !== 'group' && bus.type !== 'aux') issues.push({ code: 'unsupported-bus-type', busId: bus.id, type: bus.type });
    });
    this.tracks.forEach((track) => {
      if (track.busId) {
        const target = this.getBus(track.busId);
        if (!target) issues.push({ code: 'missing-group-bus', trackId: track.id, busId: track.busId });
        else if (target.type !== 'group') issues.push({ code: 'track-route-not-group', trackId: track.id, busId: track.busId });
      }
      Object.keys(track.sends || {}).forEach((busId) => {
        const target = this.getBus(busId);
        if (!target) issues.push({ code: 'missing-aux-bus', trackId: track.id, busId });
        else if (target.type !== 'aux') issues.push({ code: 'send-target-not-aux', trackId: track.id, busId });
      });
    });
    return { valid: issues.length === 0, issues, topology: 'track-to-group/master; track-send-to-aux; buses-to-master' };
  }

  // Remove stale/unsupported references from legacy or externally edited data.
  repairRouting() {
    const before = this.validateRouting();
    const seenBusIds = new Set();
    this.buses = this.buses.filter((bus) => {
      if (seenBusIds.has(bus.id)) return false;
      seenBusIds.add(bus.id);
      return true;
    });
    this.tracks.forEach((track) => {
      const route = track.busId && this.getBus(track.busId);
      if (!route || route.type !== 'group') track.busId = null;
      Object.keys(track.sends || {}).forEach((busId) => {
        const target = this.getBus(busId);
        if (!target || target.type !== 'aux') { delete track.sends[busId]; delete track.sendModes?.[busId]; }
      });
    });
    const result = { before, after: this.validateRouting() };
    if (before.issues.length && typeof this.onRoutingIssues === 'function') {
      try { this.onRoutingIssues(result); } catch (error) { console.error('onRoutingIssues listener failed', error); }
    }
    return result;
  }

  // ---------- Solo logic ----------
  _anySoloTrack() {
    return this.tracks.some((t) => t.solo);
  }

  _anySoloBus() {
    return this.buses.some((b) => b.solo);
  }

  // ---------- Live insert-effect access (for UI param edits while playing) ----------
  getTrackInsertInstances(trackId) {
    const entry = this._activeSources.find((e) => e.track.id === trackId);
    return entry ? entry.insertInstances : null;
  }

  getBusInsertInstances(busId) {
    const entry = this._busNodes.get(busId);
    return entry ? entry.insertInstances : null;
  }

  // ---------- Live graph construction ----------
  // Builds (or rebuilds) one channel (insert chain + fader) per bus for this
  // playback pass and wires it to master, tapping a meter along the way.
  // Must be called before track chains are built so tracks have somewhere
  // to route to.
  async _buildBusGraph() {
    this._busNodes.clear();
    const anySolo = this._anySoloBus();
    for (const bus of this.buses) {
      const inputSum = this.ctx.createGain();
      const chain = await buildEffectChain(this.ctx, bus.inserts);
      this._collectSkipped(this._skipBuf, 'bus', bus, chain);
      const gainNode = this.ctx.createGain();
      const audible = anySolo ? bus.solo : !bus.muted;
      gainNode.gain.value = audible ? bus.gainValue : 0;
      const meter = new ChannelMeter(this.ctx);

      if (chain.input) {
        inputSum.connect(chain.input);
        chain.output.connect(gainNode);
      } else {
        inputSum.connect(gainNode);
      }
      gainNode.connect(meter.input());
      gainNode.connect(this.master);
      this._busNodes.set(bus.id, { inputSum, gainNode, meter, audible, insertInstances: chain.instances });
    }
  }

  _busDestination(busId) {
    const entry = busId && this._busNodes.get(busId);
    return entry ? entry.inputSum : this.master;
  }

  _connectTrackSidechains(entries, inputByTrackId) {
    for (const { track, insertChain } of entries) {
      (track.inserts || []).forEach((descriptor, index) => {
        if (descriptor?.type !== 'sidechainCompressor') return;
        const instance = insertChain.instances[index];
        if (!instance?.setSidechainSource) return;
        const source = descriptor.sidechainTrackId && descriptor.sidechainTrackId !== track.id
          ? inputByTrackId.get(descriptor.sidechainTrackId) : null;
        instance.setSidechainSource(source || null);
      });
    }
  }

  async playFrom(timelineSec = 0) {
    this.stop();
    this._playing = true; // reflect "about to play" immediately; graph finishes wiring below
    this._skipBuf = [];
    this.repairRouting();
    await this._buildBusGraph();
    const anySoloTrack = this._anySoloTrack();
    const now = this.ctx.currentTime;
    this._playStartedAtCtxTime = now;
    this._playStartedAtTimelineSec = timelineSec;
    this._busNodes.forEach((entry, busId) => {
      const bus = this.getBus(busId);
      if (!bus) return;
      const audible = this._anySoloBus() ? bus.solo : !bus.muted;
      bus.volumeAutomation.scheduleOnParam(entry.gainNode.gain, now, timelineSec, audible ? bus.gainValue : 0);
    });

    const sidechainEntries = [];
    const sidechainInputs = new Map();
    for (const track of this.tracks) {
      if (!track.buffer) continue;
      const audible = anySoloTrack ? track.solo : !track.muted;
      if (!audible) continue;

      const clipStart = track.offsetSec;
      const clipEnd = track.offsetSec + track.duration;
      if (clipEnd <= timelineSec) continue; // already past

      const source = this.ctx.createBufferSource();
      source.buffer = track.buffer;

      const inputGainNode = this.ctx.createGain();
      inputGainNode.gain.value = track.inputGain;

      const insertChain = await buildEffectChain(this.ctx, track.inserts);
      this._collectSkipped(this._skipBuf, 'track', track, insertChain);

      const gainNode = this.ctx.createGain(); // fader, automatable
      const panNode = this.ctx.createStereoPanner(); // automatable

      const outputGainNode = this.ctx.createGain();
      outputGainNode.gain.value = track.outputGain;

      const meter = new ChannelMeter(this.ctx);

      source.connect(inputGainNode);
      sidechainInputs.set(track.id, inputGainNode);
      sidechainEntries.push({ track, insertChain });
      if (insertChain.input) {
        inputGainNode.connect(insertChain.input);
        insertChain.output.connect(gainNode);
      } else {
        inputGainNode.connect(gainNode);
      }
      gainNode.connect(panNode);
      panNode.connect(meter.input());
      panNode.connect(outputGainNode);
      outputGainNode.connect(this._busDestination(track.busId));

      // FX sends can tap either before the channel fader (after inserts) or
      // after the pan/fader path. Legacy projects default to post-fader.
      const sendNodes = [];
      Object.entries(track.sends || {}).forEach(([busId, level]) => {
        const busEntry = this._busNodes.get(busId);
        if (!busEntry || !level) return;
        const sendGain = this.ctx.createGain();
        sendGain.gain.value = level;
        const mode = resolveSendMode(track, busId);
        const preFaderTap = insertChain.output || inputGainNode;
        (mode === 'pre' ? preFaderTap : panNode).connect(sendGain).connect(busEntry.inputSum);
        sendNodes.push({ busId, sendGain, mode });
      });

      // Automation: schedule real ramps for the remaining playback from
      // this timeline position; falls back to the static gain/pan otherwise.
      track.volumeAutomation.scheduleOnParam(gainNode.gain, now, timelineSec, track.gain);
      track.panAutomation.scheduleOnParam(panNode.pan, now, timelineSec, track.pan);

      const offsetIntoClip = Math.max(0, timelineSec - clipStart) + track.trimStart;
      const when = clipStart > timelineSec ? now + (clipStart - timelineSec) : now;
      const durationLeft = track.duration - Math.max(0, timelineSec - clipStart);

      source.start(when, offsetIntoClip, Math.max(0, durationLeft));
      this._trackMeters.set(track.id, meter);
      this._activeSources.push({
        source, track, gainNode, panNode, inputGainNode, outputGainNode, sendNodes, meter,
        insertInstances: insertChain.instances
      });
    }
    this._connectTrackSidechains(sidechainEntries, sidechainInputs);
    this._reportSkipped(this._skipBuf, 'play');
  }

  stop() {
    this._activeSources.forEach(({ source }) => {
      try { source.stop(); } catch (e) { /* already stopped */ }
    });
    this._activeSources = [];
    this._playing = false;
  }

  get isPlaying() {
    return this._playing;
  }

  getLatencyInfo() { return getAudioLatencyInfo(this.ctx); }

  getSessionLoad() { return estimateSessionLoad({ tracks: this.tracks, buses: this.buses }); }

  analyzeTrackClipping(trackId, threshold = 0.999) {
    const track = this.getTrack(trackId);
    return track?.buffer ? analyzeBufferClipping(track.buffer, threshold) : null;
  }

  analyzeMasterClipping(buffer, threshold = 0.999) {
    return analyzeBufferClipping(buffer, threshold);
  }

  currentTimelineSec() {
    if (!this._playing) return this._playStartedAtTimelineSec;
    return this._playStartedAtTimelineSec + (this.ctx.currentTime - this._playStartedAtCtxTime);
  }

  // Live-apply gain/pan/mute/bus changes to whatever is currently playing,
  // and reschedule automation from "now" so edits made mid-playback take
  // effect immediately instead of waiting for the next playFrom(). Insert
  // effect param edits are pushed live separately (see getTrackInsertInstances
  // / getBusInsertInstances) since they don't need a full rebuild either.
  refreshLiveMix() {
    const anySoloTrack = this._anySoloTrack();
    const anySoloBus = this._anySoloBus();
    const now = this.ctx.currentTime;
    const nowTimelineSec = this.currentTimelineSec();

    this._busNodes.forEach((entry, busId) => {
      const bus = this.getBus(busId);
      if (!bus) return;
      const audible = anySoloBus ? bus.solo : !bus.muted;
      bus.volumeAutomation.scheduleOnParam(entry.gainNode.gain, now, nowTimelineSec, audible ? bus.gainValue : 0);
    });

    this._activeSources.forEach(({ track, gainNode, panNode, inputGainNode, outputGainNode, sendNodes }) => {
      const audible = anySoloTrack ? track.solo : !track.muted;
      inputGainNode.gain.setTargetAtTime(track.inputGain, now, 0.01);
      outputGainNode.gain.setTargetAtTime(audible ? track.outputGain : 0, now, 0.01);
      track.volumeAutomation.scheduleOnParam(gainNode.gain, now, nowTimelineSec, audible ? track.gain : 0);
      track.panAutomation.scheduleOnParam(panNode.pan, now, nowTimelineSec, track.pan);
      (sendNodes || []).forEach(({ busId, sendGain }) => {
        sendGain.gain.setTargetAtTime(track.sends[busId] || 0, now, 0.01);
      });
    });
  }

  // Returns the most recent metered values for a track/bus/master, or null
  // if it isn't currently playing (nothing live to read).
  getTrackMeter(trackId) {
    const meter = this._trackMeters.get(trackId);
    return meter && this._playing ? meter.read() : null;
  }

  getBusMeter(busId) {
    const entry = this._busNodes.get(busId);
    return entry && this._playing ? entry.meter.read() : null;
  }

  getMasterMeter() {
    return this.masterMeter.read();
  }

  // Renders every track's trimmed+faded buffer down to one stereo AudioBuffer
  // via OfflineAudioContext — used for WAV/format export and "mixdown".
  // Mirrors the live routing: input/output gain, bus/send levels, insert FX
  // and volume/pan automation are all included so exports match what's heard.
  async renderMixdown() {
    const duration = this.totalDuration;
    if (duration <= 0) return null;
    const sampleRate = this.ctx.sampleRate;
    const offlineCtx = new OfflineAudioContext(2, Math.ceil(duration * sampleRate) + 1, sampleRate);
    this.repairRouting();
    const anySoloTrack = this._anySoloTrack();
    const anySoloBus = this._anySoloBus();

    const offlineMaster = offlineCtx.createGain();
    offlineMaster.connect(offlineCtx.destination);

    const busChannels = new Map();
    const skippedBuf = [];
    for (const bus of this.buses) {
      const inputSum = offlineCtx.createGain();
      const chain = await buildEffectChain(offlineCtx, bus.inserts);
      this._collectSkipped(skippedBuf, 'bus', bus, chain);
      const gainNode = offlineCtx.createGain();
      const audible = anySoloBus ? bus.solo : !bus.muted;
      gainNode.gain.value = audible ? bus.gainValue : 0;
      bus.volumeAutomation.scheduleOnParam(gainNode.gain, 0, 0, audible ? bus.gainValue : 0);
      if (chain.input) { inputSum.connect(chain.input); chain.output.connect(gainNode); }
      else inputSum.connect(gainNode);
      gainNode.connect(offlineMaster);
      busChannels.set(bus.id, inputSum);
    }
    const destFor = (busId) => busChannels.get(busId) || offlineMaster;
    const sidechainEntries = [];
    const sidechainInputs = new Map();

    for (const track of this.tracks) {
      if (!track.buffer) continue;
      const audible = anySoloTrack ? track.solo : !track.muted;
      if (!audible) continue;

      const rendered = track.renderTrimmedBuffer(offlineCtx);
      if (!rendered || rendered.length === 0) continue;

      const source = offlineCtx.createBufferSource();
      source.buffer = rendered;
      const inputGainNode = offlineCtx.createGain();
      inputGainNode.gain.value = track.inputGain;
      const insertChain = await buildEffectChain(offlineCtx, track.inserts);
      this._collectSkipped(skippedBuf, 'track', track, insertChain);
      const gainNode = offlineCtx.createGain();
      const panNode = offlineCtx.createStereoPanner();
      const outputGainNode = offlineCtx.createGain();
      outputGainNode.gain.value = track.outputGain;

      source.connect(inputGainNode);
      sidechainInputs.set(track.id, inputGainNode);
      sidechainEntries.push({ track, insertChain });
      if (insertChain.input) { inputGainNode.connect(insertChain.input); insertChain.output.connect(gainNode); }
      else inputGainNode.connect(gainNode);
      gainNode.connect(panNode).connect(outputGainNode);
      outputGainNode.connect(destFor(track.busId));

      Object.entries(track.sends || {}).forEach(([busId, level]) => {
        const busInput = busChannels.get(busId);
        if (!busInput || !level) return;
        const sendGain = offlineCtx.createGain();
        sendGain.gain.value = level;
        const mode = resolveSendMode(track, busId);
        const preFaderTap = insertChain.output || inputGainNode;
        (mode === 'pre' ? preFaderTap : panNode).connect(sendGain).connect(busInput);
      });

      // Offline context time == absolute timeline seconds here (everything
      // is scheduled with absolute times), so ctxNow/timelineStartSec are both 0.
      track.volumeAutomation.scheduleOnParam(gainNode.gain, 0, 0, track.gain);
      track.panAutomation.scheduleOnParam(panNode.pan, 0, 0, track.pan);

      source.start(track.offsetSec);
    }

    this._connectTrackSidechains(sidechainEntries, sidechainInputs);
    this._reportSkipped(skippedBuf, 'render');
    const rendered = await offlineCtx.startRendering();
    const canAnalyzeRenderedAudio = rendered && Number.isInteger(rendered.numberOfChannels) && Number.isInteger(rendered.length) && typeof rendered.getChannelData === 'function' && rendered.length > 0;
    this.lastRenderDiagnostics = {
      clipping: canAnalyzeRenderedAudio ? analyzeBufferClipping(rendered) : null,
      clippingAnalysisAvailable: canAnalyzeRenderedAudio,
      sessionLoad: this.getSessionLoad(),
      sampleRate: rendered.sampleRate,
      length: rendered.length,
      channels: rendered.numberOfChannels
    };
    return rendered;
  }
}
