const SUPPORTED_RATES = new Set([8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000]);

export function validateAudioExportOptions(options = {}, source = {}) {
  const sampleRate = Number(options.sampleRate ?? source.sampleRate ?? 44100);
  const bitDepth = Number(options.bitDepth ?? 16);
  const channels = options.channels ?? 'stereo';
  const targetRmsDb = options.targetRmsDb === '' || options.targetRmsDb == null ? null : Number(options.targetRmsDb);
  const peakCeilingDb = options.peakCeilingDb === '' || options.peakCeilingDb == null ? null : Number(options.peakCeilingDb);
  if (!SUPPORTED_RATES.has(sampleRate)) throw new RangeError('Choose a supported sample rate (8–96 kHz).');
  if (![16, 24, 32].includes(bitDepth)) throw new RangeError('WAV bit depth must be 16, 24 or 32-bit PCM.');
  if (!['mono', 'stereo', 'source'].includes(channels)) throw new TypeError('Channel mode must be mono, stereo or source.');
  if (targetRmsDb !== null && (!Number.isFinite(targetRmsDb) || targetRmsDb < -60 || targetRmsDb > 0)) throw new RangeError('Average loudness target must be between -60 and 0 dBFS.');
  if (peakCeilingDb !== null && (!Number.isFinite(peakCeilingDb) || peakCeilingDb < -12 || peakCeilingDb > 0)) throw new RangeError('Peak ceiling must be between -12 and 0 dBFS.');
  return { sampleRate, bitDepth, channels, targetRmsDb, peakCeilingDb };
}

function makeBuffer(channels, sampleRate, context) {
  const length = channels[0]?.length || 1;
  if (context?.createBuffer) {
    const buffer = context.createBuffer(channels.length, length, sampleRate);
    channels.forEach((data, i) => buffer.getChannelData(i).set(data));
    return buffer;
  }
  return { numberOfChannels: channels.length, sampleRate, length, duration: length / sampleRate, getChannelData: (i) => channels[i] };
}

export function prepareAudioBuffer(input, context, rawOptions = {}) {
  if (!input || !Number.isInteger(input.numberOfChannels) || input.numberOfChannels < 1 || !Number.isFinite(input.sampleRate) || !Number.isInteger(input.length)) throw new TypeError('A valid AudioBuffer is required for export.');
  const options = validateAudioExportOptions(rawOptions, input);
  const outChannels = options.channels === 'mono' ? 1 : options.channels === 'stereo' ? 2 : input.numberOfChannels;
  const outLength = Math.max(1, Math.round(input.length * options.sampleRate / input.sampleRate));
  const source = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i));
  const resampled = source.map((channel) => {
    const out = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) {
      const pos = i * input.sampleRate / options.sampleRate;
      const left = Math.min(Math.floor(pos), channel.length - 1);
      const right = Math.min(left + 1, channel.length - 1);
      const fraction = pos - left;
      out[i] = channel[left] + (channel[right] - channel[left]) * fraction;
    }
    return out;
  });
  let channels;
  if (outChannels === 1) {
    channels = [new Float32Array(outLength)];
    for (const channel of resampled) for (let i = 0; i < outLength; i++) channels[0][i] += channel[i] / resampled.length;
  } else if (outChannels === 2) {
    if (resampled.length === 1) channels = [resampled[0], resampled[0].slice()];
    else if (resampled.length === 2) channels = resampled;
    else channels = [new Float32Array(outLength), new Float32Array(outLength)];
    if (resampled.length > 2) {
      for (let i = 0; i < outLength; i++) {
        channels[0][i] = resampled.filter((_, c) => c % 2 === 0).reduce((sum, ch) => sum + ch[i], 0) / Math.ceil(resampled.length / 2);
        channels[1][i] = resampled.filter((_, c) => c % 2 === 1).reduce((sum, ch) => sum + ch[i], 0) / Math.floor(resampled.length / 2);
      }
    }
  } else channels = resampled;

  if (options.targetRmsDb !== null) {
    let sum = 0, count = 0;
    for (const channel of channels) for (const sample of channel) { sum += sample * sample; count++; }
    const rms = Math.sqrt(sum / Math.max(1, count));
    if (rms > 0) {
      const gain = Math.pow(10, options.targetRmsDb / 20) / rms;
      for (const channel of channels) for (let i = 0; i < channel.length; i++) channel[i] *= gain;
    }
  }
  if (options.peakCeilingDb !== null) {
    const ceiling = Math.pow(10, options.peakCeilingDb / 20);
    for (const channel of channels) for (let i = 0; i < channel.length; i++) channel[i] = Math.max(-ceiling, Math.min(ceiling, channel[i]));
  }
  return makeBuffer(channels, options.sampleRate, context);
}
