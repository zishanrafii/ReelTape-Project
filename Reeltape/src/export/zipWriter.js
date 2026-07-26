// Genuine, dependency-free ZIP writer. No external library (no JSZip) —
// this hand-writes real ZIP local file headers, a real CRC-32, and a real
// central directory, using the STORE (method 0, no compression) method.
// The output is a valid, standard ZIP file: any unzip tool / OS file
// browser can open it. We skip DEFLATE compression on purpose — audio
// data (WAV/OGG) is already compressed or high-entropy, so STORE keeps
// this encoder small and fully correct rather than shipping a partial/
// buggy inflate implementation.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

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
    this._chunks.push(new Uint8Array(local.buffer), nameBytes, bytes);
    this._offset += 30 + nameBytes.length + bytes.length;

    this._entries.push({ nameBytes, size: bytes.length, crc, time, date: dosDate, offset });
    return this;
  }

  toBlob(mimeType = 'application/zip') {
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
