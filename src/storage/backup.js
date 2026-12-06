import { listProjectSummaries, loadProject, saveProject, setFavorite } from './projectStore.js';
import { buildProjectZipAsync, readProjectZip } from '../export/projectZip.js';
import { ZipWriter } from '../export/zipWriter.js';
import { asBlob, readZipEntries, verifyEntry } from '../export/zipReader.js';

// Full backup = one outer ZIP containing every project's own .rtzip
// (produced by the real ZIP writer from Phase 7), plus a manifest. Each
// project keeps traveling as a self-contained .rtzip, so a single project
// can also be pulled back out of a backup file by hand if needed.
//
// Prompt 03: projects are exported ONE AT A TIME (loaded lazily from storage, audio streamed as Blob
// parts), never all in memory together, and a project with a damaged asset is still exported (the asset
// is skipped and listed in `backup-warnings.json` and in the returned blob's `warnings`). Version
// history is not part of a backup (unchanged).
export async function exportFullBackup({ onProgress } = {}) {
  const summaries = await listProjectSummaries();
  const zip = new ZipWriter();
  const warnings = [];
  const manifest = {
    formatVersion: 1,
    exportedAt: Date.now(),
    projectCount: summaries.length,
    projects: summaries.map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt, favorite: !!p.favorite }))
  };
  zip.addFile('backup-manifest.json', JSON.stringify(manifest, null, 2));
  let done = 0;
  for (const s of summaries) {
    const project = await loadProject(s.id);
    if (!project) { warnings.push({ project: s.name, error: 'The project disappeared during the backup.' }); continue; }
    const assetWarnings = [];
    const projectBlob = await buildProjectZipAsync(project, { onMissingAudio: 'skip', warnings: assetWarnings });
    assetWarnings.forEach((w) => warnings.push({ project: s.name, ...w }));
    await zip.addBlob(`projects/${s.id}.rtzip`, projectBlob);
    done++;
    if (onProgress) { try { onProgress({ done, total: summaries.length, name: s.name }); } catch (_) { /* UI hook */ } }
  }
  if (warnings.length) zip.addFile('backup-warnings.json', JSON.stringify(warnings, null, 2));
  const blob = zip.toBlob();
  blob.warnings = warnings;
  return blob;
}

// Restores every project found in a backup ZIP. Existing projects with a
// matching id are overwritten (same put() semantics as a normal save);
// nothing is silently merged or renamed. Each project is restored independently: one damaged
// project is reported in `failed` and does not stop the others.
// Returns { restored, failed: [{ name, error }] }.
export async function importFullBackup(input, { onProgress } = {}) {
  const file = await asBlob(input);
  const entries = await readZipEntries(file);
  const manifestEntry = entries.find((e) => e.name === 'backup-manifest.json');
  if (!manifestEntry) throw new Error('Not a valid Reeltape backup file (missing backup-manifest.json).');

  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(await (await verifyEntry(file, manifestEntry)).arrayBuffer()));
  } catch (_) { throw new Error('This backup file is damaged (its manifest cannot be read or its checksum is invalid).'); }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      (manifest.formatVersion !== undefined && manifest.formatVersion !== 1) || !Array.isArray(manifest.projects)) {
    throw new Error('This backup file is invalid (unsupported format or missing project list).');
  }
  const ids = new Set();
  for (const p of manifest.projects) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id.trim() ||
        p.id.includes('/') || p.id.includes('\\') || p.id === '.' || p.id === '..' || ids.has(p.id)) {
      throw new Error('This backup file is invalid (project list contains an invalid or duplicate id).');
    }
    ids.add(p.id);
  }
  if (manifest.projectCount !== undefined && (!Number.isInteger(manifest.projectCount) || manifest.projectCount < manifest.projects.length)) {
    throw new Error('This backup file is invalid (project count does not match its manifest).');
  }

  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  let restored = 0;
  const failed = [];
  let done = 0;
  for (const item of manifest.projects) {
    const entryName = `projects/${item.id}.rtzip`;
    const entry = byName.get(entryName);
    try {
      if (!entry) throw new Error('the project archive is missing from this backup');
      // Verify the outer backup entry before parsing the nested project archive. The inner .rtzip
      // then verifies each of its own entries as usual.
      const inner = await verifyEntry(file, entry);
      const project = await readProjectZip(inner, { lazy: true });
      if (project.id !== item.id) throw new Error('the project id does not match the backup manifest');
      if (!Array.isArray(project.tracks)) throw new Error('the project has no track list');
      // A backup is external data: clashing asset ids are stored under new ids instead of failing the project.
      await saveProject(project, { onConflict: 'remap' });
      if (item.favorite) await setFavorite(project.id, true);
      restored++;
    } catch (err) {
      console.warn(`Could not restore "${entryName}":`, err);
      failed.push({ name: entryName.replace(/^projects\//, ''), error: String(err && err.message || err) });
    }
    done++;
    if (onProgress) { try { onProgress({ done, total: manifest.projects.length }); } catch (_) { /* UI hook */ } }
  }
  return { restored, failed };
}
