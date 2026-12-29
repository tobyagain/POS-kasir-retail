// IndexedDB wrapper — buka DB, migrasi, operasi dasar
import { DB_NAME, DB_VERSION, STORES } from './schema.js';

let dbInstance = null;

// Tutup koneksi DB aktif dan reset cache instance (berguna untuk multi-tab & testing)
export function closeDB() {
  if (dbInstance) {
    try { dbInstance.close?.(); } catch (_) {}
    dbInstance = null;
  }
}

// Buka/upgrade DB — panggil sekali saat app start
export function openDB() {
  return new Promise((resolve, reject) => {
    if (dbInstance) {
      resolve(dbInstance);
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      dbInstance = request.result;
      dbInstance.onversionchange = () => {
        try { dbInstance?.close?.(); } catch (_) {}
        dbInstance = null;
      };
      dbInstance.onclose = () => {
        dbInstance = null;
      };
      resolve(dbInstance);
    };

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      const oldVersion = event.oldVersion;

      // Migrasi v0→v1: buat semua store
      if (oldVersion < 1) {
        STORES.forEach(storeDef => {
          const store = db.createObjectStore(storeDef.name, {
            keyPath: storeDef.keyPath,
            autoIncrement: storeDef.autoIncrement || false
          });
          if (storeDef.indexes) {
            storeDef.indexes.forEach(idx => {
              store.createIndex(idx.name, idx.keyPath, { unique: idx.unique || false });
            });
          }
        });

        // Seed data meta awal
        const metaTx = event.target.transaction.objectStore('meta');
        metaTx.add({ key: 'counterStruk', value: { periode: '', next: 1 } });
        metaTx.add({ key: 'counterNota', value: { periode: '', next: 1 } });
        metaTx.add({ key: 'counterDelivery', value: { periode: '', next: 1 } });
        metaTx.add({ key: 'counterRetur', value: { prefix: 'RET', resetBulanan: true, terakhir: 0, bulanTerakhir: null } });
        metaTx.add({ key: 'counterReturBeli', value: { prefix: 'RB', resetBulanan: true, terakhir: 0, bulanTerakhir: null } });
        metaTx.add({ key: 'toko', value: { nama: 'Toko Saya', alamat: '', telp: '' } });
        metaTx.add({ key: 'printerEnabled', value: false });
        metaTx.add({ key: 'printerWidth', value: '58' });
        metaTx.add({ key: 'drawerEnabled', value: false });
        metaTx.add({ key: 'printMethod', value: 'browser' });
        metaTx.add({ key: 'resetStrukBulanan', value: true });
        metaTx.add({ key: 'metodeBayarAktif', value: ['tunai', 'qris'] });
        metaTx.add({ key: 'backupTerakhir', value: 0 });
      }

      // Migrasi v1→v2: tambah store customers, deliveryOrders, index sales.tipeOrder, meta counterDelivery
      if (oldVersion < 2) {
        const upgradeTx = event.target.transaction;
        const createStoreIfMissing = (name) => {
          if (db.objectStoreNames.contains(name)) return;
          const storeDef = STORES.find(s => s.name === name);
          if (!storeDef) return;
          const store = db.createObjectStore(storeDef.name, {
            keyPath: storeDef.keyPath,
            autoIncrement: storeDef.autoIncrement || false
          });
          if (storeDef.indexes) {
            storeDef.indexes.forEach(idx => {
              store.createIndex(idx.name, idx.keyPath, { unique: idx.unique || false });
            });
          }
        };

        createStoreIfMissing('customers');
        createStoreIfMissing('deliveryOrders');

        if (db.objectStoreNames.contains('sales')) {
          const salesStore = upgradeTx.objectStore('sales');
          if (!salesStore.indexNames.contains('tipeOrder')) {
            salesStore.createIndex('tipeOrder', 'tipeOrder', { unique: false });
          }
        }

        if (db.objectStoreNames.contains('meta')) {
          const metaStore = upgradeTx.objectStore('meta');
          const req = metaStore.get('counterDelivery');
          req.onsuccess = () => {
            if (!req.result) {
              metaStore.put({ key: 'counterDelivery', value: { periode: '', next: 1 } });
            }
          };
        }
      }

      // Migrasi v2→v3: tambah store heldOrders + index performa non-unique
      if (oldVersion < 3) {
        const upgradeTx = event.target.transaction;
        const createStoreIfMissing = (name) => {
          if (db.objectStoreNames.contains(name)) return;
          const storeDef = STORES.find(s => s.name === name);
          if (!storeDef) return;
          const store = db.createObjectStore(storeDef.name, {
            keyPath: storeDef.keyPath,
            autoIncrement: storeDef.autoIncrement || false
          });
          if (storeDef.indexes) {
            storeDef.indexes.forEach(idx => {
              store.createIndex(idx.name, idx.keyPath, { unique: idx.unique || false });
            });
          }
        };
        const ensureIndex = (storeName, indexName, keyPath, unique = false) => {
          if (!db.objectStoreNames.contains(storeName)) return;
          const store = upgradeTx.objectStore(storeName);
          if (!store.indexNames.contains(indexName)) {
            store.createIndex(indexName, keyPath, { unique });
          }
        };

        createStoreIfMissing('heldOrders');
        ensureIndex('products', 'aktif', 'aktif', false);
        ensureIndex('purchases', 'noNota', 'noNota', false);
        ensureIndex('sales', 'customerId', 'customerId', false);
        ensureIndex('stockMoves', 'produkTanggal', ['produkId', 'tanggal'], false);
        ensureIndex('deliveryOrders', 'noOrder', 'noOrder', false);
      }

      // Migrasi v3→v4: tambah store returns + seed counterRetur & counterReturBeli
      if (oldVersion < 4) {
        const upgradeTx = event.target.transaction;
        if (!db.objectStoreNames.contains('returns')) {
          const storeDef = STORES.find(s => s.name === 'returns');
          if (storeDef) {
            const store = db.createObjectStore(storeDef.name, {
              keyPath: storeDef.keyPath,
              autoIncrement: storeDef.autoIncrement || false
            });
            if (storeDef.indexes) {
              storeDef.indexes.forEach(idx => {
                store.createIndex(idx.name, idx.keyPath, { unique: idx.unique || false });
              });
            }
          }
        }

        if (db.objectStoreNames.contains('meta')) {
          const metaStore = upgradeTx.objectStore('meta');
          const seedIfMissing = (key, value) => {
            const req = metaStore.get(key);
            req.onsuccess = () => {
              if (!req.result) metaStore.put({ key, value });
            };
          };
          seedIfMissing('counterRetur', { prefix: 'RET', resetBulanan: true, terakhir: 0, bulanTerakhir: null });
          seedIfMissing('counterReturBeli', { prefix: 'RB', resetBulanan: true, terakhir: 0, bulanTerakhir: null });
        }

        // Backfill tipeOrder = 'delivery' untuk transaksi delivery legacy yang hanya punya field `delivery`
        if (db.objectStoreNames.contains('sales')) {
          const salesStore = upgradeTx.objectStore('sales');
          if (typeof salesStore.openCursor === 'function') {
            const cursorReq = salesStore.openCursor();
            cursorReq.onsuccess = (ev) => {
              const cursor = ev.target.result;
              if (!cursor) return;
              const sale = cursor.value;
              if (sale && sale.delivery && !sale.tipeOrder) {
                sale.tipeOrder = 'delivery';
                cursor.update(sale);
              }
              cursor.continue();
            };
          }
        }
      }
    };
  });
}

// Get satu record by key
export async function getByKey(storeName, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Get semua record dari store
export async function getAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Get via index
export async function getByIndex(storeName, indexName, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const idx = tx.objectStore(storeName).index(indexName);
    const req = idx.getAll(value);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Hitung jumlah record via index tanpa memuat seluruh isi store
export async function countByIndex(storeName, indexName, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const idx = tx.objectStore(storeName).index(indexName);
    if (typeof idx.count === 'function') {
      const req = value === undefined ? idx.count() : idx.count(value);
      req.onsuccess = () => resolve(Number(req.result) || 0);
      req.onerror = () => reject(req.error);
      return;
    }
    const req = idx.getAll(value);
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result.length : 0);
    req.onerror = () => reject(req.error);
  });
}

// Put (insert/update) satu record
export async function put(storeName, record) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(record);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Delete record by key
export async function deleteByKey(storeName, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// Transaksi manual — untuk operasi atomik lintas store
// Callback terima map { storeName: objectStore }
export async function transaction(storeNames, mode, callback) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, mode);
    const stores = {};
    storeNames.forEach(name => {
      stores[name] = tx.objectStore(name);
    });

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx._abortError || tx.error);
    tx.onabort = () => reject(tx._abortError || tx.error || new Error('Transaction aborted'));

    try {
      callback(stores, tx);
    } catch (err) {
      tx.abort();
      reject(err);
    }
  });
}

// Helper: generate ID dengan prefiks (crypto.randomUUID sesuai CLAUDE.md §6 + fallback aman)
export function generateId(prefix) {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

// Helper: format nomor dokumen TRX-YYMM-NNNN
export function formatNomorDokumen(prefix, periode, seq) {
  return `${prefix}-${periode}-${String(seq).padStart(4, '0')}`;
}

// Helper: periode YYMM dari epoch ms
export function getPeriode(timestamp) {
  const d = new Date(timestamp);
  const yy = String(d.getFullYear()).slice(2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return yy + mm;
}
