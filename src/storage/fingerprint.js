// Content identity of an audio source: (size, CRC-32). The store already records both for every
// committed asset, so "is this source the asset that is stored under this id?" is one metadata read
// plus a fingerprint of the SOURCE. The expensive part (hashing bytes) is avoided in steady state:
//
//   - A Blob is immutable, so its fingerprint is cached per Blob object (WeakMap) the first time it is
//     known: when it is staged (the CRC is computed while writing), or when it is loaded from storage
//     (the stored CRC is remembered). Autosaves of an unchanged project therefore hash NOTHING.
//   - A store-hydrated lazy entry ({ read()/readBlob(), crc32 }) IS the committed asset by construction;
//     its stored CRC is trusted.
//   - Everything else is hashed: a Blob not seen before (e.g. one just read from an imported file) once,
//     an ArrayBuffer EVERY time (it is mutable, so a cached value could be stale).
//   - A `crc32` merely CLAIMED by an imported file is never trusted as identity (a forged value could make
//     different bytes look like an existing asset); it is only used to verify bytes while they are staged.
import { crc32, crc32Blob } from './crc32.js';

const cache = new WeakMap(); // Blob -> { size, crc32 }
export const fingerprintStats = { hashedBytes: 0, hashedSources: 0, cacheHits: 0, trusted: 0 };
export const resetFingerprintStats = () => { fingerprintStats.hashedBytes = 0; fingerprintStats.hashedSources = 0; fingerprintStats.cacheHits = 0; fingerprintStats.trusted = 0; };

const isBlob = (x) => typeof Blob !== 'undefined' && x instanceof Blob;
const u8 = (x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array(x.buffer, x.byteOffset, x.byteLength));

export function rememberFingerprint(blob, fp) {
  if (isBlob(blob) && fp && Number.isFinite(fp.size) && Number.isFinite(fp.crc32)) cache.set(blob, { size: fp.size, crc32: fp.crc32 >>> 0 });
}
export const peekFingerprint = (blob) => (isBlob(blob) ? cache.get(blob) || null : null);

function hashed(size) { fingerprintStats.hashedBytes += size; fingerprintStats.hashedSources++; }

// source: { blob | data | readBlob() | read(), byteLength?, crc32? }  ->  { size, crc32 }
export async function fingerprintOf(source) {
  const lazy = typeof source.readBlob === 'function' || typeof source.read === 'function';
  if (!source.blob && !source.data && lazy && Number.isFinite(source.crc32) && Number.isFinite(source.byteLength)) {
    fingerprintStats.trusted++;
    return { size: source.byteLength, crc32: source.crc32 >>> 0 };
  }
  if (source.blob) {
    const hit = cache.get(source.blob);
    if (hit) { fingerprintStats.cacheHits++; return hit; }
    const fp = { size: source.blob.size, crc32: await crc32Blob(source.blob) };
    hashed(fp.size); cache.set(source.blob, fp);
    return fp;
  }
  if (source.data) {
    const bytes = u8(source.data); hashed(bytes.byteLength);
    return { size: bytes.byteLength, crc32: crc32(bytes) };
  }
  // lazy entry without a stored CRC: read it (verified by the store) and hash
  const blob = typeof source.readBlob === 'function' ? await source.readBlob() : new Blob([await source.read()]);
  const fp = { size: blob.size, crc32: await crc32Blob(blob) };
  hashed(fp.size);
  return fp;
}
