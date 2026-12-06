import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReleaseMetadata, tagMp3Blob, tagWavBlob, applyAudioMetadata } from '../src/export/metadata.js';

test('normalizes release metadata and trims bounded text', () => {
  const result = normalizeReleaseMetadata({ title: '  Song  ', artist: ' Artist ', year: '2026' });
  assert.equal(result.title, 'Song'); assert.equal(result.artist, 'Artist'); assert.equal(result.year, 2026); assert.equal(result.album, '');
});
test('rejects invalid year and unsupported/oversized artwork', () => {
  assert.throws(() => normalizeReleaseMetadata({ year: '26' }), /four-digit/);
  assert.throws(() => normalizeReleaseMetadata({ artwork: 'data:image/gif;base64,AAAA' }), /PNG, JPEG, or WebP/);
  assert.throws(() => normalizeReleaseMetadata({ artwork: `data:image/png;base64,${'A'.repeat(2_800_001)}` }), /2 MB/);
});
test('embeds ID3v2.3 text frames in MP3 and leaves untagged files unchanged', async () => {
  const source = new Blob([new Uint8Array([0xff,0xfb,0x90,0x64])], { type: 'audio/mpeg' });
  const tagged = await tagMp3Blob(source, { title: 'Song', artist: 'Artist', year: 2026 });
  const bytes = new Uint8Array(await tagged.arrayBuffer());
  assert.equal(String.fromCharCode(...bytes.slice(0,3)), 'ID3');
  assert.equal(String.fromCharCode(...bytes.slice(10,14)), 'TIT2');
  assert.ok(Buffer.from(bytes).indexOf(Buffer.from('TPE1')) > 10);
  assert.equal(await (await tagMp3Blob(source, {})).size, source.size);
});
test('embeds APIC cover artwork in MP3', async () => {
  const source = new Blob([new Uint8Array([1,2,3])], { type: 'audio/mpeg' });
  const art = 'data:image/png;base64,' + btoa('png');
  const tagged = new Uint8Array(await (await tagMp3Blob(source, { artwork: art })).arrayBuffer());
  assert.ok(new TextDecoder().decode(tagged).includes('APIC'));
});
test('embeds RIFF INFO metadata in WAV and updates RIFF size', async () => {
  const wav = new Uint8Array(44); wav.set([82,73,70,70],0); wav.set([87,65,86,69],8); wav.set([102,109,116,32],12); wav.set([100,97,116,97],36);
  const view = new DataView(wav.buffer); view.setUint32(4,36,true); view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true); view.setUint32(24,44100,true); view.setUint32(28,88200,true); view.setUint16(32,2,true); view.setUint16(34,16,true); view.setUint32(40,0,true);
  const tagged = new Uint8Array(await (await tagWavBlob(new Blob([wav]), { title: 'Song', artist: 'Artist' })).arrayBuffer());
  assert.equal(String.fromCharCode(...tagged.slice(44,48)), 'LIST');
  assert.equal(String.fromCharCode(...tagged.slice(56,60)), 'INAM');
  assert.equal(new DataView(tagged.buffer).getUint32(4,true), tagged.length - 8);
});
test('does not falsely tag unsupported browser-recorded formats', async () => {
  const blob = new Blob(['audio'], { type: 'audio/webm' });
  assert.equal(await applyAudioMetadata(blob, 'webm', { title: 'Song' }), blob);
});
