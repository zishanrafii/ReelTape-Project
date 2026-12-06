// Genuine, dependency-free ZIP writer. No external library (no JSZip) —
// this hand-writes real ZIP local file headers, a real CRC-32, and a real
// central directory, using the STORE (method 0, no compression) method.
// The output is a valid, standard ZIP file: any unzip tool / OS file
// browser can open it. We skip DEFLATE compression on purpose — audio
// data (WAV/OGG) is already compressed or high-entropy, so STORE keeps
// this encoder small and fully correct rather than shipping a partial/
// buggy inflate implementation.

import { crc32, crc32Blob } from '../storage/crc32.js';

const ZIP_MAX = 0xFFFFFFFF;
export class ZipLimitError extends Error {
  constructor(message) { super(message); this.name = 'ZipLimitError'; }
}
const tooBig = (what) => new ZipLimitError(`${what} is over 4 GB, which the .rtzip/ZIP format ReelTape writes cannot hold (ZIP64 is not supported). Remove or shorten some audio, or export fewer projects at once.`);

// DOS date/time packing (ZIP spec section 4.4.6).
function dosDateTime(date = new Date()) {
  const time = ((date.getHours() & 0x1F) << 11) | ((date.getMinutes() & 0x3F) << 5) | ((date.getSeconds() >> 1) & 0x1F);
  const dosYear = Math.max(0, date.getFullYear() - 1980) & 0x7F;
  const dateVal = (dosYear << 9) | (((date.getMonth() + 1) & 0xF) << 5) | (date.getDate() & 0x1F);
  return { time, date: dateVal };
}

function utf8Bytes(str) {
  return new TextEncoder().encode(str);
}

export class ZipWriter {
  constructor() {
    this._entries = []; // { nameBytes, data, crc, dosTime, dosDate, offset }
    this._chunks = [];
    this._offset = 0;
  }

  // data: Uint8Array | ArrayBuffer | string
  addFile(name, data, date = new Date()) {
    let bytes;
    if (typeof data === 'string') bytes = utf8Bytes(data);
    else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else bytes = data;

    const nameBytes = utf8Bytes(name);
    const crc = crc32(bytes);
    const { time, date: dosDate } = dosDateTime(date);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);   // local file header signature
    local.setUint16(4, 20, true);           // version needed
    local.setUint16(6, 0x0800, true);       // general purpose flag: UTF-8 name
    local.setUint16(8, 0, true);            // method: 0 = store
    local.setUint16(10, time, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, bytes.length, true); // compressed size
    local.setUint32(22, bytes.length, true); // uncompressed size
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);           // extra field length

    const offset = this._offset;
    if (offset + 30 + nameBytes.length + bytes.length > ZIP_MAX) throw tooBig(`The archive (at "${name}")`);
    this._chunks.push(new Uint8Array(local.buffer), nameBytes, bytes);
    this._offset += 30 + nameBytes.length + bytes.length;

    this._entries.push({ nameBytes, size: bytes.length, crc, time, date: dosDate, offset });
    return this;
  }

  // Adds a Blob/File WITHOUT reading it into JS memory: the Blob becomes a part of the final Blob.
  // `crc32` may be supplied when already known (e.g. stored with a verified audio asset); otherwise
  // it is computed by streaming the Blob in slices.
  async addBlob(name, blob, { crc32: knownCrc, date = new Date() } = {}) {
    const nameBytes = utf8Bytes(name);
    const size = blob.size;
    const crc = knownCrc !== undefined ? knownCrc >>> 0 : await crc32Blob(blob);
    const { time, date: dosDate } = dosDateTime(date);
    const offset = this._offset;
    if (size > ZIP_MAX || offset + 30 + nameBytes.length + size > ZIP_MAX) throw tooBig(`"${name}"`);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, time, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    this._chunks.push(new Uint8Array(local.buffer), nameBytes, blob);
    this._offset += 30 + nameBytes.length + size;
    this._entries.push({ nameBytes, size, crc, time, date: dosDate, offset });
    return this;
  }

  toBlob(mimeType = 'application/zip') {
    if (this._entries.length > 0xFFFE) throw tooBig('The number of files');
    const centralChunks = [];
    let centralSize = 0;
    for (const e of this._entries) {
      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014b50, true); // central directory signature
      central.setUint16(4, 20, true);         // version made by
      central.setUint16(6, 20, true);         // version needed
      central.setUint16(8, 0x0800, true);     // flags
      central.setUint16(10, 0, true);         // method: store
      central.setUint16(12, e.time, true);
      central.setUint16(14, e.date, true);
      central.setUint32(16, e.crc, true);
      central.setUint32(20, e.size, true);    // compressed
      central.setUint32(24, e.size, true);    // uncompressed
      central.setUint16(28, e.nameBytes.length, true);
      central.setUint16(30, 0, true);         // extra length
      central.setUint16(32, 0, true);         // comment length
      central.setUint16(34, 0, true);         // disk number start
      central.setUint16(36, 0, true);         // internal attrs
      central.setUint32(38, 0, true);         // external attrs
      central.setUint32(42, e.offset, true);  // relative offset of local header
      centralChunks.push(new Uint8Array(central.buffer), e.nameBytes);
      centralSize += 46 + e.nameBytes.length;
    }

    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);       // end of central directory signature
    end.setUint16(4, 0, true);
    end.setUint16(6, 0, true);
    end.setUint16(8, this._entries.length, true);
    end.setUint16(10, this._entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, this._offset, true);    // offset of start of central directory
    end.setUint16(20, 0, true);

    return new Blob([...this._chunks, ...centralChunks, new Uint8Array(end.buffer)], { type: mimeType });
  }
}
