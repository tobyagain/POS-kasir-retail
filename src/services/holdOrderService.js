// Service persistensi Hold / Parkir Pesanan di localStorage
import {
  validateHoldCandidate,
  createHeldOrder,
  addHeldOrder,
  removeHeldOrder
} from '../core/holdOrder.js';

const STORAGE_KEY = 'pos_held_orders_v1';

function readList() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(o => o && typeof o === 'object' && o.id) : [];
  } catch (err) {
    console.warn('Gagal membaca pesanan parkir:', err);
    return [];
  }
}

function writeList(list) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.isArray(list) ? list : []));
    return true;
  } catch (err) {
    console.warn('Gagal menyimpan pesanan parkir:', err);
    return false;
  }
}

export function listHeldOrders() {
  return readList();
}

export function countHeldOrders() {
  return readList().length;
}

export function saveHeldOrder({ items, diskonNota = 0, deliveryForm = null, kasir = '' } = {}) {
  const check = validateHoldCandidate(items);
  if (!check.ok) {
    throw new Error('Keranjang kosong — tambahkan produk terlebih dahulu');
  }

  const current = readList();
  const maxSeq = current.reduce((max, o) => Math.max(max, Number(o?.seq) || 0), 0);
  const order = createHeldOrder({
    items,
    diskonNota,
    deliveryForm,
    kasir,
    now: Date.now(),
    seq: maxSeq + 1
  });

  const next = addHeldOrder(current, order);
  writeList(next);
  return order;
}

export function takeHeldOrder(id) {
  if (!id) return null;
  const current = readList();
  const found = current.find(o => o.id === id) || null;
  if (!found) return null;
  writeList(removeHeldOrder(current, id));
  return found;
}

export function deleteHeldOrder(id) {
  const current = readList();
  const next = removeHeldOrder(current, id);
  writeList(next);
  return next;
}

export function clearHeldOrders() {
  writeList([]);
}
