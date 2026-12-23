// Logika murni fitur Hold / Parkir Pesanan (tanpa DOM / localStorage)

export const MAX_HELD_ORDERS = 30;

export function validateHoldCandidate(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, reason: 'keranjang-kosong' };
  }
  return { ok: true };
}

function toSafeInt(val) {
  const n = Math.round(Number(val) || 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function cloneItem(item) {
  const qty = Math.max(0, Number(item?.qty) || 0);
  const hargaJualSnapshot = toSafeInt(item?.hargaJualSnapshot);
  const hppSnapshot = toSafeInt(item?.hppSnapshot);
  const diskonItem = toSafeInt(item?.diskonItem);
  const rawSubtotal = item?.subtotal !== undefined
    ? Number(item.subtotal)
    : qty * hargaJualSnapshot - diskonItem;
  const subtotal = Math.max(0, Math.round(Number(rawSubtotal) || 0));

  return {
    ...item,
    produkId: item?.produkId ?? null,
    nama: String(item?.nama ?? ''),
    qty,
    hargaJualSnapshot,
    hppSnapshot,
    diskonItem,
    subtotal
  };
}

function cloneDeliveryForm(deliveryForm, ongkir) {
  if (!deliveryForm || typeof deliveryForm !== 'object') return null;
  return {
    customerId: deliveryForm.customerId || null,
    nama: String(deliveryForm.nama || ''),
    telepon: String(deliveryForm.telepon || ''),
    alamat: String(deliveryForm.alamat || ''),
    kurir: String(deliveryForm.kurir || 'Kurir Lokal'),
    catatan: String(deliveryForm.catatan || ''),
    ongkir
  };
}

export function createHeldOrder({
  items,
  diskonNota = 0,
  deliveryForm = null,
  kasir = '',
  now = Date.now(),
  seq = 1
} = {}) {
  const validation = validateHoldCandidate(items);
  if (!validation.ok) {
    throw new Error('Keranjang kosong — tidak ada item untuk diparkir');
  }

  const safeSeq = Math.max(1, Math.round(Number(seq) || 1));
  const safeNow = Number.isFinite(Number(now)) ? Number(now) : 0;
  const clonedItems = items.map(cloneItem);
  const safeDiskon = toSafeInt(diskonNota);
  const ongkir = toSafeInt(deliveryForm?.ongkir);
  const clonedDelivery = cloneDeliveryForm(deliveryForm, ongkir);

  const totalQty = clonedItems.reduce((sum, it) => sum + it.qty, 0);
  const subtotalBarang = clonedItems.reduce((sum, it) => sum + it.subtotal, 0);
  const totalNetto = Math.max(0, subtotalBarang - safeDiskon) + ongkir;

  const customerName = String(clonedDelivery?.nama || '').trim();
  const label = customerName || `Parkir #${safeSeq}`;

  return {
    id: `hld_${safeNow}_${safeSeq}`,
    seq: safeSeq,
    label,
    tanggal: safeNow,
    items: clonedItems,
    diskonNota: safeDiskon,
    deliveryForm: clonedDelivery,
    totalQty,
    subtotalBarang,
    ongkir,
    totalNetto,
    kasir: String(kasir || '')
  };
}

export function addHeldOrder(list, order) {
  const base = Array.isArray(list) ? list : [];
  if (!order || !order.id) return [...base].slice(0, MAX_HELD_ORDERS);
  const withoutDup = base.filter(it => it && it.id !== order.id);
  return [order, ...withoutDup].slice(0, MAX_HELD_ORDERS);
}

export function removeHeldOrder(list, id) {
  const base = Array.isArray(list) ? list : [];
  if (!id) return [...base];
  return base.filter(it => it && it.id !== id);
}
