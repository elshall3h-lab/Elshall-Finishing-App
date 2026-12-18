// محوّل IndexedDB للاستخدام الفعلي على الهاتف (بدون مكتبات خارجية).
import { STORES, DB_VERSION } from '../core/schema.js';

export class IdbAdapter {
  constructor(name = 'finishing-app') { this.name = name; this.db = null; }

  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.name, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const [store, def] of Object.entries(STORES)) {
          if (!db.objectStoreNames.contains(store)) {
            const os = db.createObjectStore(store, { keyPath: 'id' });
            for (const ix of def.indexes) os.createIndex(ix, ix);
          }
        }
      };
      req.onsuccess = () => { this.db = req.result; resolve(this); };
      req.onerror = () => reject(req.error);
    });
  }

  _tx(store, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, mode);
      const os = tx.objectStore(store);
      const req = fn(os);
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  get(store, id) { return this._tx(store, 'readonly', (os) => os.get(id)); }
  put(store, rec) { return this._tx(store, 'readwrite', (os) => os.put(rec)); }
  list(store) { return this._tx(store, 'readonly', (os) => os.getAll()); }
  delete(store, id) { return this._tx(store, 'readwrite', (os) => os.delete(id)); }
  clear(store) { return this._tx(store, 'readwrite', (os) => os.clear()); }
}
