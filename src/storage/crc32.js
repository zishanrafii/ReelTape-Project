// Streaming CRC-32 (IEEE, the same polynomial ZIP uses). Used for asset integrity (per chunk and
// whole asset) and for ZIP entries, so large audio never needs a second pass or a giant buffer.
// Slicing-by-4 keeps it fast enough for hundreds of MB in plain JS.
const T = (() => {
  const t = new Uint32Array(256 * 4);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  for (let n = 0; n < 256; n++) {
    let c = t[n];
    for (let k = 1; k < 4; k++) { c = t[c & 0xFF] ^ (c >>> 8); t[k * 256 + n] = c >>> 0; }
  }
  return t;
})();

// State is the raw running value; start with CRC_INIT, finish with crc32Final().
export const CRC_INIT = 0xFFFFFFFF;

export function crc32Update(state, bytes) {
  let c = state >>> 0;
  let i = 0;
  const n = bytes.length;
  const end4 = n - (n % 4);
  for (; i < end4; i += 4) {
    c ^= bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    c = T[768 + (c & 0xFF)] ^ T[512 + ((c >>> 8) & 0xFF)] ^ T[256 + ((c >>> 16) & 0xFF)] ^ T[(c >>> 24) & 0xFF];
  }
  for (; i < n; i++) c = T[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return c >>> 0;
}

export const crc32Final = (state) => (state ^ 0xFFFFFFFF) >>> 0;

export function crc32(bytes) { return crc32Final(crc32Update(CRC_INIT, bytes)); }

// CRC-32 of a Blob/File without loading it whole: reads `sliceSize` bytes at a time.
export async function crc32Blob(blob, sliceSize = 8 * 1024 * 1024) {
  let state = CRC_INIT;
  for (let off = 0; off < blob.size; off += sliceSize) {
    state = crc32Update(state, new Uint8Array(await blob.slice(off, Math.min(blob.size, off + sliceSize)).arrayBuffer()));
  }
  return crc32Final(state);
}
