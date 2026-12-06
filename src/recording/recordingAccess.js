// The single gate every recording path goes through. Recording needs live
// input, so it explicitly asks the engine for the microphone (which triggers
// the browser prompt the first time) and only then hands out the stream.
// Throws MicrophoneError (denied / unavailable / error) with a user-facing
// message; nothing else in the app depends on this succeeding.
export async function acquireRecordingStream(engine) {
  if (!engine.ready) engine.initContext();
  await engine.requestMicrophone();
  await engine.resume();
  const stream = engine.getRecordingStream();
  if (!stream) throw new Error('Recording stream is unavailable.');
  return stream;
}
