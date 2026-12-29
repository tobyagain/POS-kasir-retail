// Service persistensi Hold / Parkir Pesanan di IndexedDB (store `heldOrders`)
// Dengan migrasi otomatis satu kali dari localStorage legacy (`pos_held_orders_v1`).
import { getAll, transaction } from '../data/db.js';
import {
  MAX_HELD_ORDERS,
  validateHoldCandidate,
  createHeldOrder,
  addHeldOrder
} from '../core/holdOrder.js';

const LEGACY_STORAGE_KEY = 'pos_held_orders_v1';

function sortOrdersDesc(list) {
  return [...list].sort((a, b) => {
    const dt = (Number(b?.tanggal) || 0) - (Number(a?.tanggal) || 0);
    if (dt !== 0) return dt;
    return (Number(b?.seq) || 0) - (Number(a?.seq) || 0);
  });
}

let migrationPromise = null;

async function runLegacyMigration(raw) {
  let legacyOrders = [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      legacyOrders = parsed.filter(o => o && typeof o === 'object' && o.id);
    }
  } catch (_) {
    // JSON legacy korup — bersihkan agar tidak menghambat operasi berikutnya
    try { localStorage.removeItem(LEGACY_STORAGE_KEY); } catch (_) {}
    return;
  }

  if (legacyOrders.length > 0) {
    await transaction(['heldOrders'], 'readwrite', (stores, tx) => {
      const req = stores.heldOrders.getAll();
      req.onerror = () => tx.abort();
      req.onsuccess = () => {
        const existing = Array.isArray(req.result) ? req.result : [];
        const existingIds = new Set(existing.map(o => o.id));
        const merged = sortOrdersDesc([
          ...existing,
          ...legacyOrders.filter(o => !existingIds.has(o.id))
        ]).slice(0, MAX_HELD_ORDERS);
        const keepIds = new Set(merged.map(o => o.id));

        for (const o of existing) {
          if (!keepIds.has(o.id)) stores.heldOrders.delete(o.id);
        }
        for (const o of merged) {
          if (!existingIds.has(o.id)) stores.heldOrders.put(o);
        }
      };
    });
  }

  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch (_) {
    // Abaikan jika localStorage read-only setelah migrasi sukses ke IDB
  }
}

async function migrateLegacyHeldOrdersIfNeeded() {
  if (typeof localStorage === 'undefined') return;
  if (migrationPromise) return migrationPromise;

  let raw = null;
  try {
    raw = localStorage.getItem(LEGACY_STORAGE_KEY);
  } catch (_) {
    return;
  }
  if (raw === null) return;

  migrationPromise = runLegacyMigration(raw).finally(() => {
    migrationPromise = null;
  });
  return migrationPromise;
}

export async function listHeldOrders() {
  await migrateLegacyHeldOrdersIfNeeded();
  const rows = await getAll('heldOrders');
  return sortOrdersDesc(Array.isArray(rows) ? rows : []);
}

export async function countHeldOrders() {
  const list = await listHeldOrders();
  return list.length;
}

export async function saveHeldOrder({ items, diskonNota = 0, deliveryForm = null, kasir = '' } = {}) {
  const check = validateHoldCandidate(items);
  if (!check.ok) {
    throw new Error('Keranjang kosong — tambahkan produk terlebih dahulu');
  }

  await migrateLegacyHeldOrdersIfNeeded();

  let savedOrder = null;
  await transaction(['heldOrders'], 'readwrite', (stores, tx) => {
    const req = stores.heldOrders.getAll();
    req.onerror = () => tx.abort();
    req.onsuccess = () => {
      const current = sortOrdersDesc(Array.isArray(req.result) ? req.result : []);
      const maxSeq = current.reduce((max, o) => Math.max(max, Number(o?.seq) || 0), 0);
      savedOrder = createHeldOrder({
        items,
        diskonNota,
        deliveryForm,
        kasir,
        now: Date.now(),
        seq: maxSeq + 1
      });

      const next = addHeldOrder(current, savedOrder);
      const keepIds = new Set(next.map(o => o.id));

      for (const old of current) {
        if (!keepIds.has(old.id)) {
          stores.heldOrders.delete(old.id);
        }
      }
      stores.heldOrders.put(savedOrder);
    };
  });

  return savedOrder;
}

export async function takeHeldOrder(id) {
  if (!id) return null;
  await migrateLegacyHeldOrdersIfNeeded();

  let found = null;
  await transaction(['heldOrders'], 'readwrite', (stores, tx) => {
    const req = stores.heldOrders.get(id);
    req.onerror = () => tx.abort();
    req.onsuccess = () => {
      found = req.result || null;
      if (found) {
        stores.heldOrders.delete(id);
      }
    };
  });

  return found;
}

export async function deleteHeldOrder(id) {
  await migrateLegacyHeldOrdersIfNeeded();

  let remaining = [];
  await transaction(['heldOrders'], 'readwrite', (stores, tx) => {
    const loadAll = () => {
      const listReq = stores.heldOrders.getAll();
      listReq.onerror = () => tx.abort();
      listReq.onsuccess = () => {
        remaining = sortOrdersDesc(Array.isArray(listReq.result) ? listReq.result : []);
      };
    };

    if (!id) {
      loadAll();
      return;
    }

    const delReq = stores.heldOrders.delete(id);
    delReq.onerror = () => tx.abort();
    delReq.onsuccess = () => loadAll();
  });

  return remaining;
}

export async function clearHeldOrders() {
  await migrateLegacyHeldOrdersIfNeeded();
  await transaction(['heldOrders'], 'readwrite', (stores) => {
    stores.heldOrders.clear();
  });
}
