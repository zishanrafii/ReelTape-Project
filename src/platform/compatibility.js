// Runtime capability reporting. This reports APIs exposed by the current browser;
// it does not claim that every device/OS combination has been physically tested.
const has = (value) => Boolean(value);

export function identifyPlatform(env = globalThis) {
  const nav = env.navigator || {};
  const ua = String(nav.userAgent || '');
  const platform = String(nav.platform || '');
  let browser = 'Unknown browser';
  if (/Edg\//.test(ua)) browser = 'Microsoft Edge';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/CriOS\//.test(ua)) browser = 'Chrome (iOS)';
  else if (/FxiOS\//.test(ua)) browser = 'Firefox (iOS)';
  else if (/Chrome\//.test(ua)) browser = 'Chrome / Chromium';
  else if (/Safari\//.test(ua)) browser = 'Safari / WebKit';

  let os = 'Unknown operating system';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && Number(nav.maxTouchPoints) > 1)) os = 'iOS / iPadOS';
  else if (/Windows/i.test(ua) || /Win/i.test(platform)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua) || /Mac/i.test(platform)) os = 'macOS';
  else if (/Linux/i.test(ua) || /Linux/i.test(platform)) os = 'Linux';
  return { browser, os, userAgent: ua };
}

function capability(name, available, detail, limited = false) {
  return { name, status: !available ? 'unavailable' : limited ? 'limited' : 'available', detail };
}

export function getCompatibilityReport(env = globalThis) {
  const nav = env.navigator || {};
  const win = env.window || env;
  const secure = Boolean(env.isSecureContext);
  const AudioCtx = win.AudioContext || win.webkitAudioContext;
  const OfflineCtx = win.OfflineAudioContext || win.webkitOfflineAudioContext;
  const mediaRecorder = win.MediaRecorder;
  const recorder = typeof mediaRecorder === 'function';
  const webm = recorder && typeof mediaRecorder.isTypeSupported === 'function'
    ? mediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus') || mediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
    : false;
  const audioRecorder = recorder && typeof mediaRecorder.isTypeSupported === 'function'
    ? ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].some((type) => mediaRecorder.isTypeSupported(type))
    : false;
  const storage = nav.storage || {};
  const pointer = win.matchMedia ? win.matchMedia('(pointer: coarse)').matches : false;
  const touch = 'ontouchstart' in win || Number(nav.maxTouchPoints) > 0;
  const rows = [
    capability('Web Audio playback', has(AudioCtx), 'AudioContext / webkitAudioContext'),
    capability('Offline audio rendering', has(OfflineCtx), 'OfflineAudioContext / webkitOfflineAudioContext'),
    capability('Microphone recording', secure && has(nav.mediaDevices?.getUserMedia), secure ? 'getUserMedia permission and device availability are still required' : 'Requires HTTPS or localhost'),
    capability('MediaRecorder audio export', recorder && audioRecorder, recorder ? 'At least one common audio recording MIME type is exposed' : 'MediaRecorder API is unavailable'),
    capability('WebM video export', recorder && webm, webm ? 'Browser reports VP8/VP9 WebM recording support' : 'WebM encoder is not reported by this browser'),
    capability('IndexedDB project storage', has(nav) && has(env.indexedDB), 'Required for local project persistence'),
    capability('Persistent storage request', secure && has(storage.persist), secure ? 'Browser may grant persistence; approval is browser-controlled' : 'Requires secure context'),
    capability('Storage quota estimate', has(storage.estimate), 'Quota/usage estimates where implemented', !has(storage.estimate)),
    capability('Service worker / PWA', secure && has(nav.serviceWorker), secure ? 'Registration supported; installability has additional browser rules' : 'Requires HTTPS or localhost'),
    capability('Web MIDI hardware input', secure && has(nav.requestMIDIAccess), secure ? 'Requires browser and OS MIDI support' : 'Requires secure context; commonly unavailable on iOS'),
    capability('Screen wake lock', secure && has(nav.wakeLock?.request), 'Optional; browser may deny or release it'),
    capability('File System Access API', secure && has(win.showSaveFilePicker), 'Optional direct-save API; download fallback remains available'),
    capability('Touch input', touch, touch ? (pointer ? 'Coarse pointer detected' : 'Touch events detected') : 'No touch input reported', touch && !pointer),
  ];
  const identity = identifyPlatform(env);
  return {
    ...identity,
    secureContext: secure,
    overall: rows.every((row) => row.status !== 'unavailable') ? 'ready-with-limitations' : 'partial-support',
    rows,
    checkedAt: new Date().toISOString(),
  };
}
