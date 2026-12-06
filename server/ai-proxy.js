import http from 'node:http';

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

export function createAiProxyServer({ env = process.env, fetchImpl = fetch } = {}) {
  return http.createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/ai/status') {
      return send(200, { provider: 'elevenlabs', configured: Boolean(env.ELEVENLABS_API_KEY), features: { sixStemSeparation: Boolean(env.ELEVENLABS_API_KEY), voiceIsolation: Boolean(env.ELEVENLABS_API_KEY) } });
    }
    if (req.method !== 'POST' || !['/api/ai/stems', '/api/ai/isolate'].includes(url.pathname)) return send(404, { error: 'Not found' });
    if (!env.ELEVENLABS_API_KEY) return send(503, { error: 'ElevenLabs is not configured. Add ELEVENLABS_API_KEY to the server .env file.' });
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_UPLOAD_BYTES) { req.destroy(); return send(413, { error: 'Audio upload exceeds the 100 MB server limit.' }); }
        chunks.push(chunk);
      }
      const incoming = new Request('http://localhost/api/ai/stems', { method: 'POST', headers: { 'content-type': req.headers['content-type'] || 'application/octet-stream' }, body: Buffer.concat(chunks) });
      const form = await incoming.formData();
      const file = form.get('file');
      if (!file || typeof file.arrayBuffer !== 'function') return send(400, { error: 'A WAV audio file is required.' });
      const outgoing = new FormData();
      const isIsolation = url.pathname === '/api/ai/isolate';
      outgoing.append(isIsolation ? 'audio' : 'file', new Blob([await file.arrayBuffer()], { type: file.type || 'audio/wav' }), file.name || 'reeltape-mix.wav');
      if (!isIsolation) outgoing.append('stem_variation_id', 'six_stems_v1');
      const upstream = await fetchImpl(isIsolation ? 'https://api.elevenlabs.io/v1/audio-isolation' : 'https://api.elevenlabs.io/v1/music/stem-separation', {
        method: 'POST', headers: { 'xi-api-key': env.ELEVENLABS_API_KEY }, body: outgoing
      });
      if (!upstream.ok) {
        const detail = (await upstream.text()).slice(0, 1200);
        return send(upstream.status, { error: `ElevenLabs stem separation failed (${upstream.status}).`, detail });
      }
      const archive = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(200, { 'content-type': isIsolation ? (upstream.headers.get('content-type') || 'audio/mpeg') : 'application/zip', 'content-length': archive.length, 'cache-control': 'no-store' });
      res.end(archive);
    } catch (error) {
      if (!res.headersSent) send(500, { error: error?.message || 'AI proxy failed.' });
    }
  });
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const server = createAiProxyServer();
  const port = Number(process.env.AI_PROXY_PORT || 8787);
  server.listen(port, '127.0.0.1', () => console.log(`ReelTape AI proxy listening on http://127.0.0.1:${port}`));
}
