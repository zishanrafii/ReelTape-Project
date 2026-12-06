import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZipWriter } from '../src/export/zipWriter.js';
import { readZipEntries, ZipFormatError } from '../src/export/zipReader.js';
import { readProjectZip } from '../src/export/projectZip.js';

const projectManifest = (extra = {}) => ({ id: 'portable-project', name: 'Portable Project', formatVersion: 2, tracks: [], audio: [], ...extra });
const archive = (files) => {
  const zip = new ZipWriter();
  for (const [name, data] of files) zip.addFile(name, data);
  return zip.toBlob();
};
const tamper = async (blob, offset, value) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  bytes[offset] = value;
  return new Blob([bytes]);
};

test('portable ZIP reader rejects duplicate entry names instead of choosing an ambiguous copy', async () => {
  const zip = await archive([['project.json', JSON.stringify(projectManifest())], ['project.json', '{}']]);
  await assert.rejects(() => readZipEntries(zip), (e) => e instanceof ZipFormatError && e.code === 'duplicate-entry');
});

test('portable ZIP reader rejects traversal and absolute entry paths', async () => {
  for (const name of ['../outside.json', '/absolute.json', 'folder/../../outside.json', 'C:/outside.json', 'folder\\outside.json']) {
    await assert.rejects(() => readZipEntries(archive([[name, 'x']])), (e) => e instanceof ZipFormatError && e.code === 'unsafe-path');
  }
});

test('portable ZIP reader rejects a central directory count that does not match its records', async () => {
  const zip = await archive([['project.json', JSON.stringify(projectManifest())]]);
  const bad = await tamper(zip, zip.size - 12, 2); // EOCD total-entry count low byte
  await assert.rejects(() => readZipEntries(bad), (e) => e instanceof ZipFormatError && e.code === 'invalid-zip');
});

test('portable ZIP import verifies local header filename and metadata against the central directory', async () => {
  const zip = await archive([['project.json', JSON.stringify(projectManifest())]]);
  const entry = (await readZipEntries(zip))[0];
  const badName = await tamper(zip, entry.localOffset + 30, 'x'.charCodeAt(0));
  await assert.rejects(() => readProjectZip(badName), (e) => e instanceof ZipFormatError && e.code === 'header-mismatch');
  const badCrc = await tamper(zip, entry.localOffset + 14, 0xFF);
  await assert.rejects(() => readProjectZip(badCrc), (e) => e instanceof ZipFormatError && e.code === 'header-mismatch');
});

test('portable project manifest rejects unsupported versions and unsafe referenced audio paths', async () => {
  const unsupported = await archive([['project.json', JSON.stringify(projectManifest({ formatVersion: 99 }))]]);
  await assert.rejects(() => readProjectZip(unsupported), (e) => e instanceof ZipFormatError && e.code === 'invalid-project-manifest' && /not supported/.test(e.message));
  const traversal = await archive([['project.json', JSON.stringify(projectManifest({ tracks: [{ meta: { name: 'Bad' }, file: '../../escape.wav' }] }))]]);
  await assert.rejects(() => readProjectZip(traversal), (e) => e instanceof ZipFormatError && e.code === 'invalid-project-manifest' && /unsafe audio path/.test(e.message));
});

test('portable project manifest requires a project id and track list', async () => {
  const missingId = await archive([['project.json', JSON.stringify({ tracks: [] })]]);
  await assert.rejects(() => readProjectZip(missingId), (e) => e instanceof ZipFormatError && /project id is missing/.test(e.message));
  const missingTracks = await archive([['project.json', JSON.stringify({ id: 'x' })]]);
  await assert.rejects(() => readProjectZip(missingTracks), (e) => e instanceof ZipFormatError && /track list is missing/.test(e.message));
});

test('portable project manifest rejects unsafe project ids and audio references outside the audio directory', async () => {
  const unsafeId = await archive([['project.json', JSON.stringify(projectManifest({ id: '../escape' }))]]);
  await assert.rejects(() => readProjectZip(unsafeId), (e) => e instanceof ZipFormatError && /project id.*unsafe/.test(e.message));
  const unsafeAudio = await archive([['project.json', JSON.stringify(projectManifest({ audio: [{ id: 'a1', file: 'README.txt' }] }))], ['README.txt', 'not audio']]);
  await assert.rejects(() => readProjectZip(unsafeAudio), (e) => e instanceof ZipFormatError && /audio asset 1 has invalid metadata/.test(e.message));
});

test('portable ZIP reader rejects oversized central-directory metadata before allocating it', async () => {
  const zip = await archive([['project.json', JSON.stringify(projectManifest())]]);
  const bytes = new Uint8Array(await zip.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const eocd = bytes.length - 22;
  view.setUint32(eocd + 12, 64 * 1024 * 1024 + 1, true);
  await assert.rejects(() => readZipEntries(new Blob([bytes])), (e) => e instanceof ZipFormatError && e.code === 'central-directory-limit');
});

test('portable project import rejects oversized project manifests before JSON parsing', async () => {
  const oversized = await archive([['project.json', ' '.repeat(16 * 1024 * 1024 + 1)]]);
  await assert.rejects(() => readProjectZip(oversized), (e) => e instanceof ZipFormatError && e.code === 'manifest-limit');
});

test('portable project manifest rejects excessive track counts', async () => {
  const tooManyTracks = await archive([['project.json', JSON.stringify(projectManifest({ tracks: Array.from({ length: 10001 }, () => ({})) }))]]);
  await assert.rejects(() => readProjectZip(tooManyTracks), (e) => e instanceof ZipFormatError && e.code === 'invalid-project-manifest' && /10,000-track/.test(e.message));
});
