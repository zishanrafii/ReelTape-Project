import { buildProjectZipAsync, readProjectZip } from '../export/projectZip.js';
import { saveProject } from '../storage/projectStore.js';

async function sha256(blob, cryptoImpl = globalThis.crypto) {
  if (!cryptoImpl?.subtle?.digest) throw new Error('Secure SHA-256 is unavailable in this browser context. Open ReelTape over HTTPS to prepare cloud sync.');
  const digest = await cryptoImpl.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Build a portable, integrity-addressed snapshot without changing local storage. */
export async function createProjectSnapshot(project, { archiveBuilder = buildProjectZipAsync, cryptoImpl = globalThis.crypto } = {}) {
  if (!project || typeof project.id !== 'string' || !project.id) throw new TypeError('A saved project with an id is required.');
  const payload = await archiveBuilder(project);
  if (!(payload instanceof Blob)) throw new TypeError('The project archive builder must return a Blob.');
  return { projectId: project.id, checksum: await sha256(payload, cryptoImpl), updatedAt: Number.isFinite(project.updatedAt) ? project.updatedAt : Date.now(), payload };
}

/** Validate and persist a downloaded .rtzip under its original project id. */
export async function applyProjectSnapshot(projectId, payload, { archiveReader = readProjectZip, save = saveProject } = {}) {
  if (!(payload instanceof Blob) || !payload.size) throw new TypeError('The cloud project archive is empty or invalid.');
  const project = await archiveReader(payload, { lazy: true });
  if (project.id !== projectId) throw new Error('The downloaded project id does not match the requested project.');
  await save(project, { onConflict: 'remap' });
  return { projectId, updatedAt: project.updatedAt || null };
}
