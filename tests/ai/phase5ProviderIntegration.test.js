import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiProxyServer } from '../../server/ai-proxy.js';

async function withServer(options, fn) {
  const server = createAiProxyServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try { await fn(`http://127.0.0.1:${address.port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

test('AI proxy reports ElevenLabs as unconfigured without exposing secrets', async () => {
  await withServer({ env: {} }, async (base) => {
    const response = await fetch(`${base}/api/ai/status`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { provider: 'elevenlabs', configured: false, features: { sixStemSeparation: false, voiceIsolation: false } });
  });
});

test('AI stem endpoint refuses to run without a server-side API key', async () => {
  await withServer({ env: {} }, async (base) => {
    const form = new FormData();
    form.append('file', new Blob(['wav-data'], { type: 'audio/wav' }), 'test.wav');
    const response = await fetch(`${base}/api/ai/stems`, { method: 'POST', body: form });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /ELEVENLABS_API_KEY/);
  });
});

test('AI stem endpoint forwards uploaded audio to the real six-stem provider', async () => {
  let forwarded = false;
  await withServer({
    env: { ELEVENLABS_API_KEY: 'test-secret' },
    fetchImpl: async (url, options) => {
      forwarded = true;
      assert.equal(url, 'https://api.elevenlabs.io/v1/music/stem-separation');
      assert.equal(options.headers['xi-api-key'], 'test-secret');
      const form = options.body;
      assert.equal(form.get('stem_variation_id'), 'six_stems_v1');
      assert.equal(form.get('file').name, 'test.wav');
      return new Response(new Uint8Array([80, 75, 3, 4]), { status: 200, headers: { 'content-type': 'application/zip' } });
    }
  }, async (base) => {
    const form = new FormData();
    form.append('file', new Blob(['wav-data'], { type: 'audio/wav' }), 'test.wav');
    const response = await fetch(`${base}/api/ai/stems`, { method: 'POST', body: form });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [80, 75, 3, 4]);
    assert.equal(forwarded, true);
  });
});


test('AI voice isolation endpoint forwards audio to ElevenLabs Audio Isolation', async () => {
  await withServer({
    env: { ELEVENLABS_API_KEY: 'test-secret' },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.elevenlabs.io/v1/audio-isolation');
      assert.equal(options.headers['xi-api-key'], 'test-secret');
      assert.equal(options.body.get('audio').name, 'voice.wav');
      return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'content-type': 'audio/wav' } });
    }
  }, async (base) => {
    const form = new FormData();
    form.append('file', new Blob(['wav-data'], { type: 'audio/wav' }), 'voice.wav');
    const response = await fetch(`${base}/api/ai/isolate`, { method: 'POST', body: form });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'audio/wav');
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [82, 73, 70, 70]);
  });
});
