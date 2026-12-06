// These AI Studio tools genuinely require a trained model (source
// separation network, denoising network, etc.) to produce real results.
// No such model is bundled with this project, so — per the project's
// rule of never faking output — these do NOT process audio and do NOT
// return a synthesized/fake result. Each entry documents exactly what
// model format it expects and the input/output contract it will honor
// once a real model is plugged in, so a future contributor (or this
// project later) can implement it by filling in `run()` without
// changing anything else that calls into the AI Studio registry.
//
// To wire in a real model:
//   1. Ship the weights (e.g. under public/models/<name>/) in a
//      TensorFlow.js (model.json + shards) or ONNX (.onnx) format.
//   2. Load it once (e.g. via `@tensorflow/tfjs` or `onnxruntime-web`,
//      added as a real dependency) and cache the loaded model.
//   3. Replace `run()` below with real inference that returns the
//      documented output shape. Leave `status`/`requiresModel` in place
//      until that's done so the UI keeps showing it as unavailable.

function unavailable(toolLabel, requiresModel) {
  return async function run() {
    return {
      available: false,
      reason: `${toolLabel} requires a trained model (${requiresModel.format}) that is not bundled with this project.`,
      requiresModel
    };
  };
}

export const AI_PLACEHOLDERS = {
  vocalCleaner: {
    label: 'AI Vocal Cleaner',
    category: 'Restoration',
    description: 'Removes clicks, pops, sibilance spikes and mouth noise from a vocal take using a learned model.',
    status: 'placeholder',
    input: 'AudioBuffer (vocal stem)',
    output: 'AudioBuffer (cleaned vocal), same length/sampleRate as input',
    requiresModel: { format: 'ONNX or TensorFlow.js', note: 'A speech/vocal restoration model, e.g. a denoising autoencoder trained on vocal takes.' }
  },
  noiseRemoval: {
    label: 'Noise Removal',
    category: 'Restoration',
    description: 'Removes broadband background noise (hiss, hum, room tone) via a learned noise profile, beyond what a simple noise gate can do.',
    status: 'placeholder',
    input: 'AudioBuffer',
    output: 'AudioBuffer (denoised), same length/sampleRate as input',
    requiresModel: { format: 'ONNX or TensorFlow.js', note: 'A spectral denoising model (e.g. RNNoise-style or a U-Net on spectrograms).' }
  },
  echoRemoval: {
    label: 'Echo / Reverb Removal',
    category: 'Restoration',
    description: 'Reduces room echo/reverb tails from a recording to make it sound closer-mic\'d and drier.',
    status: 'placeholder',
    input: 'AudioBuffer',
    output: 'AudioBuffer (de-reverberated), same length/sampleRate as input',
    requiresModel: { format: 'ONNX or TensorFlow.js', note: 'A dereverberation model (e.g. blind RIR estimation + inverse filtering, or a learned de-reverb network).' }
  },
  voiceEnhancement: {
    label: 'Voice Enhancement',
    category: 'Restoration',
    description: 'Improves clarity/presence of a spoken or sung vocal beyond static EQ — adaptive, content-aware enhancement.',
    status: 'placeholder',
    input: 'AudioBuffer (vocal stem)',
    output: 'AudioBuffer (enhanced vocal), same length/sampleRate as input',
    requiresModel: { format: 'ONNX or TensorFlow.js', note: 'A learned speech-enhancement model.' }
  },
  stemSeparation: {
    label: 'Stem Separation',
    category: 'Separation',
    description: 'Separates a full mix into vocal, drums, bass, piano, guitar and other stems when a compatible trained source-separation model is installed.',
    status: 'placeholder',
    input: 'AudioBuffer (full mix)',
    output: '{ vocals: AudioBuffer, drums: AudioBuffer, bass: AudioBuffer, piano: AudioBuffer, guitar: AudioBuffer, other: AudioBuffer }',
    requiresModel: { format: 'ONNX or TensorFlow.js', note: 'A multi-source model such as Demucs (or compatible Spleeter variant) converted to ONNX/TFJS, with validated model weights and licensing. Piano/guitar outputs depend on the chosen model\'s trained stem set; unsupported stems must not be fabricated.' }
  },
  vocalIsolation: {
    label: 'Vocal Isolation',
    category: 'Separation',
    description: 'Isolates just the lead vocal from a full mix (a focused, 2-stem case of stem separation).',
    status: 'placeholder',
    input: 'AudioBuffer (full mix)',
    output: '{ vocals: AudioBuffer, instrumental: AudioBuffer }',
    requiresModel: { format: 'ONNX or TensorFlow.js', note: 'Same model family as Stem Separation; can share weights.' }
  },
  harmonyGenerator: {
    label: 'Harmony Generator',
    category: 'Creative',
    description: 'Generates a plausible vocal harmony line (e.g. a 3rd/5th above) that follows the detected key and melody.',
    status: 'placeholder',
    input: 'AudioBuffer (lead vocal) + detected key (see Key Detection)',
    output: 'AudioBuffer (generated harmony line), same length as input',
    requiresModel: { format: 'ONNX or TensorFlow.js', note: 'A pitch-tracking + generative model, or at minimum a robust monophonic pitch tracker feeding a pitch-shifting harmonizer.' }
  }
};

for (const key of Object.keys(AI_PLACEHOLDERS)) {
  AI_PLACEHOLDERS[key].run = unavailable(AI_PLACEHOLDERS[key].label, AI_PLACEHOLDERS[key].requiresModel);
}
