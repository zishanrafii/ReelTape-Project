// Minimal, bounded ZIP reader for ReelTape's portable STORE-method archives.
// It reads only the EOCD, central directory and local headers; entry payloads remain Blob slices.
import { crc32Blob, crc32 } from '../storage/crc32.js';

const TAIL = 22 + 65535; // EOCD + maximum ZIP comment
const MAX_ENTRIES = 20000;
// Bound metadata parsing before allocating the central directory in memory. Audio payloads remain streamed.
export const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRY_NAME_BYTES = 1024;
const dv = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const decoder = new TextDecoder();
const equalBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export class ZipFormatError extends Error {
  constructor(code, message) { super(message); this.name = 'ZipFormatError'; this.code = code; }
}

const invalid = (message, code = 'invalid-zip') => { throw new ZipFormatError(code, message); };

function safeEntryName(name) {
  if (!name || name.includes('\0') || name.startsWith('/') || name.startsWith('\\') || /^[a-z]:/i.test(name) || name.includes('\\')) return false;
  const parts = name.split('/');
  return parts.every((part, i) => part !== '..' && part !== '.' && (part !== '' || i === parts.length - 1));
}

// Accepts a Blob/File, or (backward compatible) any File-like object that only has arrayBuffer().
export async function asBlob(file) {
  if (file && typeof file.slice === 'function' && Number.isFinite(file.size)) return file;
  if (file && typeof file.arrayBuffer === 'function') return new Blob([await file.arrayBuffer()]);
  throw new ZipFormatError('not-a-file', 'Not a valid ZIP file.');
}

export async function readZipEntries(blob) {
  if (blob.size < 22) throw new ZipFormatError('not-a-zip', 'Not a valid ZIP file (too small).');
  const tailStart = Math.max(0, blob.size - TAIL);
  const tail = new Uint8Array(await blob.slice(tailStart).arrayBuffer());
  const t = dv(tail);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (t.getUint32(i, true) !== 0x06054b50) continue;
    const commentLength = t.getUint16(i + 20, true);
    if (i + 22 + commentLength === tail.length) { eocd = i; break; }
  }
  if (eocd === -1) throw new ZipFormatError('not-a-zip', 'Not a valid ZIP file (no valid end-of-central-directory record).');

  const disk = t.getUint16(eocd + 4, true);
  const centralDisk = t.getUint16(eocd + 6, true);
  const diskCount = t.getUint16(eocd + 8, true);
  const count = t.getUint16(eocd + 10, true);
  const centralSize = t.getUint32(eocd + 12, true);
  const centralOffset = t.getUint32(eocd + 16, true);
  if (diskCount === 0xFFFF || count === 0xFFFF || centralSize === 0xFFFFFFFF || centralOffset === 0xFFFFFFFF) {
    throw new ZipFormatError('zip64', 'This ZIP uses the ZIP64 format (over 4 GB), which ReelTape does not support.');
  }
  if (disk !== 0 || centralDisk !== 0 || diskCount !== count) invalid('Multi-disk ZIP archives are not supported.');
  if (count > MAX_ENTRIES) invalid(`This ZIP contains too many entries (limit ${MAX_ENTRIES}).`, 'entry-limit');
  if (centralSize > MAX_CENTRAL_DIRECTORY_BYTES) invalid(`This ZIP central directory is too large (limit ${MAX_CENTRAL_DIRECTORY_BYTES} bytes).`, 'central-directory-limit');

  const eocdAbsolute = tailStart + eocd;
  if (centralOffset + centralSize !== eocdAbsolute || centralOffset > blob.size || centralSize > blob.size - centralOffset) {
    invalid('The ZIP central directory is truncated, misplaced or inconsistent.', 'truncated');
  }
  const cd = new Uint8Array(await blob.slice(centralOffset, centralOffset + centralSize).arrayBuffer());
  const c = dv(cd);
  const entries = [];
  const names = new Set();
  const localOffsets = new Set();
  let off = 0;
  for (let i = 0; i < count; i++) {
    if (off + 46 > cd.length || c.getUint32(off, true) !== 0x02014b50) invalid(`The ZIP central directory entry ${i + 1} is malformed.`, 'central-directory');
    const nameLen = c.getUint16(off + 28, true);
    const extraLen = c.getUint16(off + 30, true);
    const commentLen = c.getUint16(off + 32, true);
    const recordEnd = off + 46 + nameLen + extraLen + commentLen;
    if (!nameLen || nameLen > MAX_ENTRY_NAME_BYTES || recordEnd > cd.length) invalid(`The ZIP central directory entry ${i + 1} has invalid field lengths or an overlong filename.`, 'central-directory');
    const rawName = cd.slice(off + 46, off + 46 + nameLen);
    const name = decoder.decode(rawName);
    const flags = c.getUint16(off + 8, true);
    const method = c.getUint16(off + 10, true);
    const compSize = c.getUint32(off + 20, true);
    const size = c.getUint32(off + 24, true);
    const localOffset = c.getUint32(off + 42, true);
    if (!safeEntryName(name)) invalid(`The ZIP contains an unsafe entry path: "${name}".`, 'unsafe-path');
    if (names.has(name)) invalid(`The ZIP contains a duplicate entry: "${name}".`, 'duplicate-entry');
    if (localOffsets.has(localOffset)) invalid('The ZIP contains multiple entries pointing to the same local header.', 'overlapping-entry');
    if (flags & (0x0001 | 0x0040 | 0x2000)) invalid(`"${name}" uses ZIP encryption, which ReelTape cannot import.`, 'encrypted');
    if (localOffset + 30 > centralOffset || compSize > centralOffset - localOffset - 30) invalid(`"${name}" points outside the ZIP data area.`, 'truncated');
    names.add(name); localOffsets.add(localOffset);
    entries.push({ name, rawName, flags, method, crc32: c.getUint32(off + 16, true), compSize, size, localOffset, centralOffset });
    off = recordEnd;
  }
  if (off !== cd.length) invalid('The ZIP central directory has unexpected trailing or unparsed data.', 'central-directory');
  return entries;
}

// The entry's bytes as a Blob slice (zero-copy). Only STORE entries can be read.
export async function entryBlob(blob, entry) {
  if (entry.method !== 0) {
    throw new ZipFormatError('compressed', `"${entry.name}" is compressed (method ${entry.method}). ReelTape can only read ZIPs it wrote itself, or ones stored without compression. Export the project again from ReelTape.`);
  }
  const head = new Uint8Array(await blob.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer());
  const h = dv(head);
  if (head.length < 30 || h.getUint32(0, true) !== 0x04034b50) throw new ZipFormatError('truncated', `"${entry.name}" has a damaged header.`);
  const flags = h.getUint16(6, true);
  const method = h.getUint16(8, true);
  const nameLen = h.getUint16(26, true);
  const extraLen = h.getUint16(28, true);
  if (flags !== entry.flags || method !== entry.method) invalid(`"${entry.name}" has inconsistent local and central ZIP headers.`, 'header-mismatch');
  const start = entry.localOffset + 30 + nameLen + extraLen;
  if (nameLen !== entry.rawName.length || start > entry.centralOffset || start + entry.compSize > entry.centralOffset) {
    throw new ZipFormatError('truncated', `"${entry.name}" is cut off: the file is incomplete.`);
  }
  const localName = new Uint8Array(await blob.slice(entry.localOffset + 30, entry.localOffset + 30 + nameLen).arrayBuffer());
  if (!equalBytes(localName, entry.rawName)) invalid(`"${entry.name}" has a mismatched local filename.`, 'header-mismatch');
  // Without a data descriptor, local sizes and CRC must agree with the central directory.
  if (!(flags & 0x0008) && (h.getUint32(14, true) !== (entry.crc32 >>> 0) || h.getUint32(18, true) !== entry.compSize || h.getUint32(22, true) !== entry.size)) {
    invalid(`"${entry.name}" has inconsistent local and central size/checksum fields.`, 'header-mismatch');
  }
  if (entry.compSize !== entry.size) invalid(`"${entry.name}" has inconsistent compressed and uncompressed sizes.`, 'size-mismatch');
  return blob.slice(start, start + entry.compSize, 'application/octet-stream');
}

export async function entryBytes(blob, entry) { return new Uint8Array(await (await entryBlob(blob, entry)).arrayBuffer()); }

// Streams the entry through CRC-32 and compares with the directory. Throws ZipFormatError('corrupt').
export async function verifyEntry(blob, entry) {
  const data = await entryBlob(blob, entry);
  const actual = await crc32Blob(data);
  if (actual !== (entry.crc32 >>> 0)) throw new ZipFormatError('corrupt', `"${entry.name}" is damaged (its checksum does not match). The file may be corrupted or incompletely downloaded.`);
  return data;
}

export { crc32 };
