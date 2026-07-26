const DB_NAME = 'reeltape-db';
const DB_VERSION = 2; // v2 adds the 'versions' store (Phase 8) and a 'favorite' field on projects
const STORE = 'projects';
const VERSIONS_STORE = 'versions';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(VERSIONS_STORE)) {
        const vs = db.createObjectStore(VERSIONS_STORE, { keyPath: 'versionId' });
        vs.createIndex('byProject', 'projectId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// A project is persisted as: metadata + track descriptors (gain/pan/offset/
// trim/etc, from Track#toJSON) + the raw audio blobs for each track, so a
// reload can fully reconstruct the mix without re-decoding from scratch
// every keystroke.
export async function saveProject(project) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(project);
    tx.oncomplete = () => resolve(project.id);
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadProject(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function listProjects() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.updatedAt - a.updatedAt));
    req.onerror = () => reject(req.error);
  });
}

// Recent projects: the N most recently updated — same store, just capped
// and re-sorted, so it stays O(all projects) rather than needing a
// separate secondary index (fine at the scale a solo user's project list
// reaches; see README Phase 8 note if that ever needs to change).
export async function listRecentProjects(limit = 5) {
  const all = await listProjects();
  return all.slice(0, limit);
}

export async function listFavoriteProjects() {
  const all = await listProjects();
  return all.filter((p) => !!p.favorite);
}

export async function setFavorite(id, favorite) {
  const project = await loadProject(id);
  if (!project) return null;
  project.favorite = !!favorite;
  return saveProject(project);
}

export async function deleteProject(id) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  // Clean up its version history too, so deleting a project doesn't leave
  // orphaned snapshots behind in IndexedDB forever.
  const versions = await listVersionsForProject(id);
  if (!versions.length) return;
  const db2 = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db2.transaction(VERSIONS_STORE, 'readwrite');
    const store = tx.objectStore(VERSIONS_STORE);
    versions.forEach((v) => store.delete(v.versionId));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ---------- Version history (Phase 8) ----------
const MAX_VERSIONS_PER_PROJECT = 20;

export async function saveVersionSnapshot(project) {
  const db = await openDb();
  const versionId = `${project.id}__${Date.now()}`;
  const snapshot = { ...project, versionId, projectId: project.id, snapshotAt: Date.now() };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(VERSIONS_STORE, 'readwrite');
    tx.objectStore(VERSIONS_STORE).put(snapshot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await pruneOldVersions(project.id);
  return versionId;
}

export async function listVersionsForProject(projectId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VERSIONS_STORE, 'readonly');
    const idx = tx.objectStore(VERSIONS_STORE).index('byProject');
    const req = idx.getAll(IDBKeyRange.only(projectId));
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.snapshotAt - a.snapshotAt));
    req.onerror = () => reject(req.error);
  });
}

export async function loadVersion(versionId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VERSIONS_STORE, 'readonly');
    const req = tx.objectStore(VERSIONS_STORE).get(versionId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function pruneOldVersions(projectId) {
  const versions = await listVersionsForProject(projectId);
  const overflow = versions.slice(MAX_VERSIONS_PER_PROJECT);
  if (!overflow.length) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VERSIONS_STORE, 'readwrite');
    const store = tx.objectStore(VERSIONS_STORE);
    overflow.forEach((v) => store.delete(v.versionId));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
