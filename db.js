/* IndexedDB storage.
 *
 * A small promise wrapper around the raw API. Notes are one object store keyed
 * by id with an index on updatedAt, which is the only ordering the list needs.
 * The schema version is explicit so a future change can migrate instead of
 * guessing, and a blocked upgrade is surfaced instead of hanging forever.
 */

const DB_NAME = 'field-notes';
const DB_VERSION = 1;
const STORE = 'notes';

let connection = null;

export function openDB() {
  if (connection) return Promise.resolve(connection);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    request.onsuccess = () => {
      connection = request.result;
      connection.onversionchange = () => {
        connection.close();
        connection = null;
      };
      resolve(connection);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Another tab is holding an old version of the database open.'));
  });
}

function run(mode, action) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    try {
      result = action(store);
    } catch (error) {
      reject(error);
      return;
    }
    tx.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('The transaction was aborted.'));
  }));
}

export function allNotes() {
  return run('readonly', (store) => store.getAll()).then((notes) => notes || []);
}

export function putNote(note) {
  return run('readwrite', (store) => store.put(note)).then(() => note);
}

export function putMany(notes) {
  return run('readwrite', (store) => {
    notes.forEach((note) => store.put(note));
    return notes.length;
  });
}

export function removeNote(id) {
  return run('readwrite', (store) => store.delete(id));
}

export function countNotes() {
  return run('readonly', (store) => store.count());
}
