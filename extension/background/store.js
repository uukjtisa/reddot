// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Recording storage: IndexedDB in the extension's own origin.
//
// The recording lives here, never in the page, so an ad redirect, a replaced
// tab or a closed tab loses nothing that already arrived. The service worker
// writes; the sink (offscreen document) reads to build the MP4. Both are
// top-level extension contexts and see the same database.
//
// sessions: { id, created, updated, state, key, title, out, video, audio,
//             runs, stalls, savedRecorded }
// chunks:   key [session, run, kind ('v'|'a'), seq] -> { t, d, key, data }

const DB = 'reddot';
const VERSION = 1;
let dbPromise = null;

// A profile's storage can fail, or never answer at all (seen after an
// extension reload). Neither may stick: the next ask tries again, and an
// answer that comes late is used from then on.
const OPEN_MS = 6000;

export function openDb() {
  if (!dbPromise) {
    let mine = null;
    const forget = () => {
      if (dbPromise === mine) dbPromise = null;
    };
    mine = dbPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The recording storage did not answer.')), OPEN_MS);
      const req = indexedDB.open(DB, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks');
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        req.result.onclose = forget; // the browser closed it under us
        resolve(req.result);
        if (!dbPromise) mine = dbPromise = Promise.resolve(req.result);
      };
      req.onerror = () => {
        clearTimeout(timer);
        reject(req.error);
      };
    });
    mine.catch(forget);
  }
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
  });
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getSession(id) {
  const db = await openDb();
  return request(db.transaction('sessions').objectStore('sessions').get(id));
}

export async function listSessions() {
  const db = await openDb();
  return request(db.transaction('sessions').objectStore('sessions').getAll());
}

export async function putSession(session) {
  const db = await openDb();
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').put({ ...session, updated: Date.now() });
  await done(tx);
}

export async function patchSession(id, patch) {
  const db = await openDb();
  const tx = db.transaction('sessions', 'readwrite');
  const store = tx.objectStore('sessions');
  const current = await request(store.get(id));
  if (current) store.put({ ...current, ...patch, updated: Date.now() });
  await done(tx);
  return current ? { ...current, ...patch } : null;
}

// Written in the same transaction as a check that the session still exists:
// chunks still in flight when a recording is saved-and-finished or discarded
// would otherwise land after the delete and never be cleaned up. Returns
// false when the session is gone.
export async function putChunks(session, items) {
  if (!items.length) return true;
  const db = await openDb();
  const tx = db.transaction(['sessions', 'chunks'], 'readwrite');
  let alive = false;
  const check = tx.objectStore('sessions').getKey(session);
  check.onsuccess = () => {
    alive = check.result !== undefined;
    if (!alive) return;
    const store = tx.objectStore('chunks');
    for (const it of items) {
      store.put({ t: it.t, d: it.d, key: it.key, data: it.data }, [session, it.r, it.k, it.q]);
    }
  };
  await done(tx);
  return alive;
}

// Chunks of one run and kind, in sequence order, read in pages so a long run
// never loads at once.
export async function* readChunks(session, run, kind, page = 240) {
  const db = await openDb();
  let lower = [session, run, kind, 0];
  let open = false;
  const upper = [session, run, kind, Infinity];
  for (;;) {
    const range = IDBKeyRange.bound(lower, upper, open, false);
    const tx = db.transaction('chunks');
    const store = tx.objectStore('chunks');
    const [values, keys] = await Promise.all([
      request(store.getAll(range, page)),
      request(store.getAllKeys(range, page)),
    ]);
    for (let i = 0; i < values.length; i++) yield { seq: keys[i][3], ...values[i] };
    if (values.length < page) return;
    lower = keys[keys.length - 1];
    open = true;
  }
}

export async function countChunks(session) {
  const db = await openDb();
  const range = IDBKeyRange.bound([session], [session, []]);
  return request(db.transaction('chunks').objectStore('chunks').count(range));
}

export async function deleteSession(id) {
  const db = await openDb();
  const tx = db.transaction(['sessions', 'chunks'], 'readwrite');
  tx.objectStore('sessions').delete(id);
  tx.objectStore('chunks').delete(IDBKeyRange.bound([id], [id, []]));
  await done(tx);
}
