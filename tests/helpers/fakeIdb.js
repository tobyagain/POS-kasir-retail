// Lightweight in-memory IndexedDB shim (zero dependency) untuk integration test Node.js
// Mendukung createObjectStore, createIndex (single & compound keyPath, unique),
// get/put/add/delete/clear/getAll/getAllKeys/openCursor/IDBKeyRange, dan transaction abort/rollback.

function deepClone(val) {
  if (val === undefined || val === null) return val;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(val); } catch { /* fallback */ }
  }
  return JSON.parse(JSON.stringify(val));
}

function getByKeyPath(obj, keyPath) {
  if (!obj || keyPath == null) return undefined;
  if (Array.isArray(keyPath)) {
    return keyPath.map((kp) => getByKeyPath(obj, kp));
  }
  return String(keyPath)
    .split('.')
    .reduce((acc, part) => (acc != null ? acc[part] : undefined), obj);
}

function compareValues(a, b) {
  if (a === b) return 0;
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const c = compareValues(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : 1;
}

function matchesKeyRange(value, query) {
  if (query === undefined || query === null) return true;
  if (query && query.__isFakeKeyRange) {
    if (query.kind === 'only') return compareValues(value, query.value) === 0;
    if (query.kind === 'bound') {
      const loCmp = compareValues(value, query.lower);
      const hiCmp = compareValues(value, query.upper);
      const loOk = query.lowerOpen ? loCmp > 0 : loCmp >= 0;
      const hiOk = query.upperOpen ? hiCmp < 0 : hiCmp <= 0;
      return loOk && hiOk;
    }
    if (query.kind === 'lowerBound') {
      const c = compareValues(value, query.lower);
      return query.lowerOpen ? c > 0 : c >= 0;
    }
    if (query.kind === 'upperBound') {
      const c = compareValues(value, query.upper);
      return query.upperOpen ? c < 0 : c <= 0;
    }
  }
  return compareValues(value, query) === 0;
}

export class FakeIDBKeyRange {
  constructor(kind, opts = {}) {
    this.__isFakeKeyRange = true;
    this.kind = kind;
    Object.assign(this, opts);
  }
  static only(value) { return new FakeIDBKeyRange('only', { value }); }
  static bound(lower, upper, lowerOpen = false, upperOpen = false) {
    return new FakeIDBKeyRange('bound', { lower, upper, lowerOpen, upperOpen });
  }
  static lowerBound(lower, lowerOpen = false) {
    return new FakeIDBKeyRange('lowerBound', { lower, lowerOpen });
  }
  static upperBound(upper, upperOpen = false) {
    return new FakeIDBKeyRange('upperBound', { upper, upperOpen });
  }
}

function makeDOMStringList(items) {
  const arr = Array.from(items);
  arr.contains = (name) => arr.includes(name);
  return arr;
}

function createRequest() {
  return { result: undefined, error: null, onsuccess: null, onerror: null };
}

class FakeIDBIndex {
  constructor(store, def) {
    this.objectStore = store;
    this.name = def.name;
    this.keyPath = def.keyPath;
    this.unique = Boolean(def.unique);
  }

  _collect(query) {
    const entries = [];
    for (const [pk, rec] of this.objectStore._data.entries()) {
      const idxKey = getByKeyPath(rec, this.keyPath);
      if (idxKey === undefined) continue;
      if (query !== undefined && !matchesKeyRange(idxKey, query)) continue;
      entries.push({ pk, idxKey, value: deepClone(rec) });
    }
    entries.sort((a, b) => compareValues(a.idxKey, b.idxKey) || compareValues(a.pk, b.pk));
    return entries;
  }

  getAll(query) {
    const req = createRequest();
    this.objectStore._tx._enqueue(() => {
      req.result = this._collect(query).map((e) => e.value);
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  get(query) {
    const req = createRequest();
    this.objectStore._tx._enqueue(() => {
      const hit = this._collect(query)[0];
      req.result = hit ? hit.value : undefined;
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  count(query) {
    const req = createRequest();
    this.objectStore._tx._enqueue(() => {
      req.result = this._collect(query).length;
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  openCursor(query, direction = 'next') {
    const req = createRequest();
    const list = this._collect(query);
    if (direction === 'prev' || direction === 'prevunique') list.reverse();
    let i = 0;
    const step = () => {
      if (i >= list.length) {
        req.result = null;
        req.onsuccess?.({ target: req });
        return;
      }
      const entry = list[i++];
      req.result = {
        key: entry.idxKey,
        primaryKey: entry.pk,
        value: entry.value,
        continue: () => queueMicrotask(step),
      };
      req.onsuccess?.({ target: req });
    };
    queueMicrotask(step);
    return req;
  }
}

class FakeObjectStoreDef {
  constructor(name, keyPath = 'id', autoIncrement = false) {
    this.name = name;
    this.keyPath = keyPath;
    this.autoIncrement = Boolean(autoIncrement);
    this.indexes = new Map();
    this.data = new Map();
    this.nextAutoKey = 1;
  }
}

class FakeIDBObjectStore {
  constructor(def, tx, workingMap) {
    this._def = def;
    this._tx = tx;
    this._data = workingMap;
    this.name = def.name;
    this.keyPath = def.keyPath;
    this.autoIncrement = def.autoIncrement;
    Object.defineProperty(this, 'indexNames', {
      get: () => makeDOMStringList(def.indexes.keys()),
    });
  }

  createIndex(name, keyPath, opts = {}) {
    if (this._def.indexes.has(name)) {
      throw new Error(`Index "${name}" sudah ada di store "${this.name}"`);
    }
    const idxDef = { name, keyPath, unique: Boolean(opts.unique) };
    this._def.indexes.set(name, idxDef);
    return new FakeIDBIndex(this, idxDef);
  }

  index(name) {
    const idxDef = this._def.indexes.get(name);
    if (!idxDef) {
      throw new Error(`Index "${name}" tidak ditemukan di store "${this.name}"`);
    }
    return new FakeIDBIndex(this, idxDef);
  }

  _checkUnique(record, pk) {
    for (const idxDef of this._def.indexes.values()) {
      if (!idxDef.unique) continue;
      const newKey = getByKeyPath(record, idxDef.keyPath);
      if (newKey === undefined || newKey === null) continue;
      for (const [otherPk, otherRec] of this._data.entries()) {
        if (compareValues(otherPk, pk) === 0) continue;
        const otherKey = getByKeyPath(otherRec, idxDef.keyPath);
        if (otherKey !== undefined && compareValues(otherKey, newKey) === 0) {
          const err = new Error(`ConstraintError: duplicate unique index "${idxDef.name}" value "${newKey}"`);
          err.name = 'ConstraintError';
          return err;
        }
      }
    }
    return null;
  }

  _fail(req, err) {
    req.error = err;
    this._tx._abortWithError(err);
    queueMicrotask(() => req.onerror?.({ target: req }));
  }

  get(key) {
    const req = createRequest();
    this._tx._enqueue(() => {
      const val = this._data.get(key);
      req.result = val !== undefined ? deepClone(val) : undefined;
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  getAll(query) {
    const req = createRequest();
    this._tx._enqueue(() => {
      const values = [];
      for (const [pk, rec] of this._data.entries()) {
        if (query !== undefined && !matchesKeyRange(pk, query)) continue;
        values.push(deepClone(rec));
      }
      req.result = values;
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  count(query) {
    const req = createRequest();
    this._tx._enqueue(() => {
      let c = 0;
      for (const pk of this._data.keys()) {
        if (query !== undefined && !matchesKeyRange(pk, query)) continue;
        c++;
      }
      req.result = c;
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  put(record, key) {
    const req = createRequest();
    const cloned = deepClone(record);
    this._tx._enqueue(() => {
      if (this._tx._aborted) return;
      const pk = key !== undefined ? key : getByKeyPath(cloned, this.keyPath);
      const uniqueErr = this._checkUnique(cloned, pk);
      if (uniqueErr) {
        this._fail(req, uniqueErr);
        return;
      }
      this._data.set(pk, cloned);
      req.result = pk;
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  add(record, key) {
    const req = createRequest();
    const cloned = deepClone(record);
    this._tx._enqueue(() => {
      if (this._tx._aborted) return;
      const pk = key !== undefined ? key : getByKeyPath(cloned, this.keyPath);
      if (this._data.has(pk)) {
        const err = new Error(`ConstraintError: key "${pk}" already exists in "${this.name}"`);
        err.name = 'ConstraintError';
        this._fail(req, err);
        return;
      }
      const uniqueErr = this._checkUnique(cloned, pk);
      if (uniqueErr) {
        this._fail(req, uniqueErr);
        return;
      }
      this._data.set(pk, cloned);
      req.result = pk;
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  delete(key) {
    const req = createRequest();
    this._tx._enqueue(() => {
      if (this._tx._aborted) return;
      this._data.delete(key);
      req.result = undefined;
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  clear() {
    const req = createRequest();
    this._tx._enqueue(() => {
      if (this._tx._aborted) return;
      this._data.clear();
      req.result = undefined;
      req.onsuccess?.({ target: req });
    });
    return req;
  }
}

class FakeIDBTransaction {
  constructor(db, storeNames, mode, isUpgrade = false) {
    this.db = db;
    this.mode = mode;
    this.isUpgrade = isUpgrade;
    this._storeNames = Array.isArray(storeNames) ? storeNames : [storeNames];
    this._aborted = false;
    this._finished = false;
    this._pending = 0;
    this._scheduledComplete = false;
    this.error = null;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;

    // Working copy untuk rollback atomik bila abort() dipanggil
    this._snapshots = new Map();
    for (const name of this._storeNames) {
      const def = db._stores.get(name);
      if (!def) continue;
      const copy = new Map();
      if (mode === 'readwrite' || isUpgrade) {
        for (const [k, v] of def.data.entries()) copy.set(k, deepClone(v));
        this._snapshots.set(name, copy);
      }
    }
  }

  objectStore(name) {
    const def = this.db._stores.get(name);
    if (!def) throw new Error(`Store "${name}" tidak ditemukan`);
    const map = this._snapshots.get(name) || def.data;
    return new FakeIDBObjectStore(def, this, map);
  }

  _enqueue(fn) {
    this._pending++;
    queueMicrotask(() => {
      try {
        if (!this._aborted) fn();
      } catch (err) {
        this._abortWithError(err);
      } finally {
        this._pending--;
        this._maybeComplete();
      }
    });
  }

  _scheduleComplete() {
    if (this._scheduledComplete) return;
    this._scheduledComplete = true;
    queueMicrotask(() => this._maybeComplete());
  }

  _maybeComplete() {
    if (this._finished || this._aborted || this._pending > 0) return;
    // Tunggu microtask lanjutan untuk memberi ruang callback onsuccess memanggil operasi baru
    queueMicrotask(() => {
      if (this._finished || this._aborted || this._pending > 0) return;
      this._finished = true;
      if (this.mode === 'readwrite' || this.isUpgrade) {
        for (const [name, map] of this._snapshots.entries()) {
          const def = this.db._stores.get(name);
          if (def) def.data = map;
        }
      }
      this.oncomplete?.({ target: this });
    });
  }

  _abortWithError(err) {
    if (this._aborted || this._finished) return;
    this._aborted = true;
    this._finished = true;
    this.error = err;
    this.onabort?.({ target: this });
  }

  abort() {
    if (this._aborted || this._finished) return;
    this._aborted = true;
    this._finished = true;
    this.onabort?.({ target: this });
  }
}

export function createFakeIndexedDB() {
  const databases = new Map();

  function getOrCreateDb(name) {
    if (!databases.has(name)) {
      const db = {
        name,
        version: 0,
        _stores: new Map(),
        onversionchange: null,
        onclose: null,
        get objectStoreNames() {
          return makeDOMStringList(this._stores.keys());
        },
        createObjectStore(storeName, opts = {}) {
          const def = new FakeObjectStoreDef(storeName, opts.keyPath ?? 'id', opts.autoIncrement);
          this._stores.set(storeName, def);
          const tx = this._activeUpgradeTx;
          if (tx) {
            tx._snapshots.set(storeName, def.data);
            return new FakeIDBObjectStore(def, tx, def.data);
          }
          return new FakeIDBObjectStore(def, new FakeIDBTransaction(this, [], 'readwrite', true), def.data);
        },
        transaction(storeNames, mode = 'readonly') {
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          const tx = new FakeIDBTransaction(this, names, mode, false);
          tx._scheduleComplete();
          return tx;
        },
        close() {
          this.onclose?.();
        },
      };
      databases.set(name, db);
    }
    return databases.get(name);
  }

  return {
    databases,
    open(name, version = 1) {
      const req = { result: null, error: null, transaction: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        const db = getOrCreateDb(name);
        const oldVersion = db.version;
        if (version > oldVersion) {
          db.version = version;
          const upgradeTx = new FakeIDBTransaction(db, Array.from(db._stores.keys()), 'versionchange', true);
          db._activeUpgradeTx = upgradeTx;
          req.result = db;
          req.transaction = upgradeTx;
          try {
            req.onupgradeneeded?.({ target: req, oldVersion, newVersion: version });
          } catch (err) {
            db._activeUpgradeTx = null;
            req.error = err;
            req.onerror?.({ target: req });
            return;
          }
          db._activeUpgradeTx = null;
          upgradeTx.oncomplete = () => {
            req.onsuccess?.({ target: req });
          };
          upgradeTx._scheduleComplete();
        } else {
          req.result = db;
          req.onsuccess?.({ target: req });
        }
      });
      return req;
    },
    deleteDatabase(name) {
      const req = createRequest();
      databases.delete(name);
      queueMicrotask(() => req.onsuccess?.({ target: req }));
      return req;
    },
  };
}

export function createFakeLocalStorage() {
  const map = new Map();
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, val) { map.set(String(key), String(val)); },
    removeItem(key) { map.delete(String(key)); },
    clear() { map.clear(); },
    get length() { return map.size; },
  };
}

export function installFakeGlobals() {
  const prevIDB = globalThis.indexedDB;
  const prevKeyRange = globalThis.IDBKeyRange;
  const prevLS = globalThis.localStorage;
  const fakeIDB = createFakeIndexedDB();
  const fakeLS = createFakeLocalStorage();

  globalThis.indexedDB = fakeIDB;
  globalThis.IDBKeyRange = FakeIDBKeyRange;
  globalThis.localStorage = fakeLS;

  return {
    fakeIDB,
    fakeLS,
    restore() {
      globalThis.indexedDB = prevIDB;
      globalThis.IDBKeyRange = prevKeyRange;
      globalThis.localStorage = prevLS;
    },
  };
}
