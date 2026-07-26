import { listProjects, saveProject } from './projectStore.js';
import { buildProjectZip, readProjectZip } from '../export/projectZip.js';
import { ZipWriter } from '../export/zipWriter.js';

// Full backup = one outer ZIP containing every project's own .rtzip
// (produced by the real ZIP writer from Phase 7), plus a manifest. Each
// project keeps traveling as a self-contained .rtzip, so a single project
// can also be pulled back out of a backup file by hand if needed.
export async function exportFullBackup() {
  const projects = await listProjects();
  const zip = new ZipWriter();
  const manifest = {
    formatVersion: 1,
    exportedAt: Date.now(),
    projectCount: projects.length,
    projects: projects.map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt, favorite: !!p.favorite }))
  };
  zip.addFile('backup-manifest.json', JSON.stringify(manifest, null, 2));
  for (const p of projects) {
    const projectBlob = buildProjectZip(p);
    zip.addFile(`projects/${p.id}.rtzip`, await projectBlob.arrayBuffer());
  }
  return zip.toBlob();
}

// Restores every project found in a backup ZIP. Existing projects with a
// matching id are overwritten (same put() semantics as a normal save);
// nothing is silently merged or renamed.
export async function importFullBackup(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const entries = readCentralDirectory(buf);
  const manifestEntry = entries.find((e) => e.name === 'backup-manifest.json');
  if (!manifestEntry) throw new Error('Not a valid Reeltape backup file (missing backup-manifest.json).');

  let restored = 0;
  for (const entry of entries) {
    if (!entry.name.startsWith('projects/') || !entry.name.endsWith('.rtzip')) continue;
    const bytes = extractEntry(buf, entry);
    const project = await readProjectZip(new Blob([bytes]));
    await saveProject(project);
    restored++;
  }
  return restored;
}

// --- shared minimal ZIP reader (same STORE-only format as zipWriter.js) ---
function readU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function readU16(b, o) { return b[o] | (b[o + 1] << 8); }

function readCentralDirectory(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (readU32(buf, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('Not a valid ZIP file.');
  const entryCount = readU16(buf, eocd + 10);
  const centralOffset = readU32(buf, eocd + 16);
  const entries = [];
  let off = centralOffset;
  for (let i = 0; i < entryCount; i++) {
    if (readU32(buf, off) !== 0x02014b50) break;
    const compSize = readU32(buf, off + 20);
    const nameLen = readU16(buf, off + 28);
    const extraLen = readU16(buf, off + 30);
    const commentLen = readU16(buf, off + 32);
    const localOffset = readU32(buf, off + 42);
    const name = new TextDecoder().decode(buf.subarray(off + 46, off + 46 + nameLen));
    entries.push({ name, compSize, localOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractEntry(buf, entry) {
  const off = entry.localOffset;
  const nameLen = readU16(buf, off + 26);
  const extraLen = readU16(buf, off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  return buf.subarray(dataStart, dataStart + entry.compSize);
}
