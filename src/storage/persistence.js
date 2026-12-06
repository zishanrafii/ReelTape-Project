// Asks the browser to treat ReelTape's storage as persistent so it is not evicted under storage
// pressure (Safari also purges script-writable storage after ~7 days without use unless persisted
// or installed). Never throws and never prompts more than once per call chain.
export async function requestPersistentStorage(storage = globalThis.navigator && globalThis.navigator.storage) {
  if (!storage || typeof storage.persist !== 'function') return { supported: false, persisted: false };
  try {
    if (typeof storage.persisted === 'function' && await storage.persisted()) return { supported: true, persisted: true };
    return { supported: true, persisted: !!(await storage.persist()) };
  } catch (err) {
    console.warn('Persistent storage request failed', err);
    return { supported: true, persisted: false, error: err };
  }
}
