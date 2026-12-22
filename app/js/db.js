// IndexedDB storage. Used by the page and by the service worker (for notification actions).
// Every write is one transaction.

const DB_NAME = 'fasting-tracker';
const DB_VERSION = 2;
let dbp = null;

export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      // Migrations go here, one `if (e.oldVersion < n)` block per version. Never drop stores.
      if (e.oldVersion < 1) {
        db.createObjectStore('fasts', { keyPath: 'id' });
        db.createObjectStore('meals', { keyPath: 'id' }).createIndex('localDate', 'localDate');
        db.createObjectStore('days', { keyPath: 'localDate' });
        db.createObjectStore('kv');
      }
      if (e.oldVersion < 2) {
        db.createObjectStore('runs', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // A newer version of the app needs to upgrade the database: close so it isn't blocked.
      db.onversionchange = () => { db.close(); dbp = null; };
      resolve(db);
    };
    req.onerror = () => { dbp = null; reject(req.error); };
    // An older copy of the app still has the database open. The upgrade continues by itself once it closes.
    req.onblocked = () => globalThis.dispatchEvent?.(new Event('db-blocked'));
  });
  return dbp;
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/** Run fn(stores) in one readwrite transaction; resolves when it commits. */
export async function write(names, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite');
    const stores = Object.fromEntries(names.map((n) => [n, tx.objectStore(n)]));
    let out;
    try { out = fn(stores); } catch (e) { tx.abort(); reject(e); return; }
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

export async function getAll(name) {
  const db = await openDB();
  return reqP(db.transaction(name).objectStore(name).getAll());
}
export async function kvGet(key) {
  const db = await openDB();
  return reqP(db.transaction('kv').objectStore('kv').get(key));
}
export const kvSet = (key, val) => write(['kv'], (s) => (val === undefined || val === null ? s.kv.delete(key) : s.kv.put(val, key)));

export async function loadAll() {
  const [fasts, meals, days, runs, settings, activeFast, lastExportAt, runPlan, runPrefs, activeWorkout, slip] = await Promise.all([
    getAll('fasts'), getAll('meals'), getAll('days'), getAll('runs'),
    kvGet('settings'), kvGet('activeFast'), kvGet('lastExportAt'), kvGet('runPlan'), kvGet('runPrefs'), kvGet('activeWorkout'), kvGet('slip'),
  ]);
  return {
    fasts, meals, days, runs, settings, activeFast: activeFast || null, lastExportAt: lastExportAt || null,
    runPlan: runPlan || null, runPrefs: runPrefs || null, activeWorkout: activeWorkout || null, slip: slip || null,
  };
}

export const newId = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

/** End the running fast at `endAt`. Returns the saved fast, or null if nothing was running. */
export async function endActiveFast(endAt) {
  let fast = null;
  // Read and write in the same transaction, so the page and the service worker can't both end it.
  await write(['fasts', 'kv'], (s) => {
    const r = s.kv.get('activeFast');
    r.onsuccess = () => {
      const a = r.result;
      if (!a) return;
      fast = { id: newId(), startAt: a.startAt, endAt: Math.max(endAt, a.startAt + 1000), goalHours: a.goalHours };
      s.fasts.put(fast);
      s.kv.delete('activeFast');
    };
  });
  return fast;
}

export async function startFast(startAt, goalHours) {
  const a = { startAt, goalHours };
  await write(['kv'], (s) => { s.kv.put(a, 'activeFast'); s.kv.delete('slip'); });
  return a;
}
