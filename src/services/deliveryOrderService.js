// deliveryOrderService — orkestrasi order delivery pending (belum bayar) & pelunasan
import { getByKey, getByIndex, put, transaction, generateId, formatNomorDokumen, getPeriode } from '../data/db.js';
import { validateDeliveryInput, nextCounterSeq } from '../core/checkout.js';
import { upsertPelanggan } from './customerService.js';
import { lunasiPenjualanDelivery } from './saleService.js';

function money(value, name) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} harus bilangan bulat rupiah >= 0`);
  return n;
}

function itemsValid(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('Tidak ada item');
  return items.map(item => {
    const qty = Number(item.qty);
    if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error('qty harus bilangan bulat > 0');
    const hargaJualSnapshot = money(item.hargaJualSnapshot, 'harga jual');
    const hppSnapshot = money(item.hppSnapshot, 'HPP');
    const diskonItem = money(item.diskonItem || 0, 'diskon item');
    const subtotal = qty * hargaJualSnapshot - diskonItem;
    if (subtotal < 0) throw new Error('diskon item melebihi subtotal');
    return { ...item, qty, hargaJualSnapshot, hppSnapshot, diskonItem, subtotal };
  });
}

/**
 * Buat delivery order status 'belum_bayar'.
 * TIDAK memotong stok agar order batal/ghosting tidak mengotori stok & laporan.
 */
export async function buatPendingDelivery({ items, diskonNota = 0, ongkir = 0, delivery, kasir = '' }) {
  const validItems = itemsValid(items);
  diskonNota = money(diskonNota, 'diskon nota');
  ongkir = money(ongkir, 'ongkir');

  const totalBruto = validItems.reduce((sum, item) => sum + item.subtotal, 0);
  if (diskonNota > totalBruto) throw new Error('diskon nota melebihi subtotal');

  const valid = validateDeliveryInput({ ...(delivery || {}), ongkir });
  if (!valid.ok) throw new Error(valid.message);

  // Auto-save pelanggan untuk autocomplete order berikutnya
  const customer = await upsertPelanggan({
    id: delivery.customerId || undefined,
    nama: delivery.nama,
    telepon: delivery.telepon || '',
    alamat: delivery.alamat,
    catatan: delivery.catatan || ''
  });

  const now = Date.now();
  const periode = getPeriode(now);
  let savedOrder;

  await transaction(['deliveryOrders', 'meta'], 'readwrite', (stores, tx) => {
    const counterReq = stores.meta.get('counterDelivery');
    counterReq.onsuccess = () => {
     const resetReq = stores.meta.get('resetStrukBulanan');
     resetReq.onsuccess = () => {
      const counter = counterReq.result?.value || { periode: '', next: 1 };
      const resetBulanan = resetReq.result?.value ?? true;
      const { seq, next } = nextCounterSeq(counter, periode, resetBulanan);
      const noOrder = formatNomorDokumen('DO', periode, seq);
      stores.meta.put({ key: 'counterDelivery', value: { periode, next } });

      savedOrder = {
        id: generateId('dlv'),
        noOrder,
        tanggal: now,
        items: validItems,
        diskonNota,
        ongkir,
        totalBruto,
        totalNetto: totalBruto - diskonNota + ongkir,
        delivery: {
          customerId: customer.id,
          nama: customer.nama,
          telepon: customer.telepon,
          alamat: customer.alamat,
          kurir: (delivery.kurir || '').trim(),
          resi: (delivery.resi || '').trim(),
          catatan: (delivery.catatan || '').trim()
        },
        statusBayar: 'belum_bayar',
        statusKirim: 'menunggu_bayar',
        saleId: null,
        kasir,
        batal: false,
        batalAlasan: null
      };

      stores.deliveryOrders.put(savedOrder);
     };
     resetReq.onerror = () => tx.abort();
    };
    counterReq.onerror = () => tx.abort();
  });

  return savedOrder;
}

/**
 * Perbarui pending delivery order (status 'belum_bayar' dan belum batal).
 * Tidak menyentuh stok atau sale; menjaga noOrder, tanggal, statusBayar, statusKirim, saleId, batal, batalAlasan.
 */
export async function updatePendingDelivery(orderId, { items, diskonNota = 0, ongkir = 0, delivery, kasir }) {
  if (!orderId) throw new Error('ID order delivery wajib diisi');

  const validItems = itemsValid(items);
  diskonNota = money(diskonNota, 'diskon nota');
  ongkir = money(ongkir, 'ongkir');

  const totalBruto = validItems.reduce((sum, item) => sum + item.subtotal, 0);
  if (diskonNota > totalBruto) throw new Error('diskon nota melebihi subtotal');

  const valid = validateDeliveryInput({ ...(delivery || {}), ongkir });
  if (!valid.ok) throw new Error(valid.message);

  // Auto-save / perbarui pelanggan
  const customer = await upsertPelanggan({
    id: delivery.customerId || undefined,
    nama: delivery.nama,
    telepon: delivery.telepon || '',
    alamat: delivery.alamat,
    catatan: delivery.catatan || ''
  });

  const now = Date.now();
  let updatedOrder;

  await transaction(['deliveryOrders'], 'readwrite', (stores, tx) => {
    const getReq = stores.deliveryOrders.get(orderId);
    getReq.onsuccess = () => {
      const current = getReq.result;
      if (!current) {
        tx._abortError = new Error('Order delivery tidak ditemukan');
        tx.abort();
        return;
      }
      if (current.batal) {
        tx._abortError = new Error('Order delivery sudah dibatalkan');
        tx.abort();
        return;
      }
      if (current.statusBayar !== 'belum_bayar') {
        tx._abortError = new Error('Order delivery sudah lunas');
        tx.abort();
        return;
      }

      updatedOrder = {
        ...current,
        id: current.id,
        noOrder: current.noOrder,
        tanggal: current.tanggal,
        items: validItems,
        diskonNota,
        ongkir,
        totalBruto,
        totalNetto: totalBruto - diskonNota + ongkir,
        delivery: {
          customerId: customer.id,
          nama: customer.nama,
          telepon: customer.telepon,
          alamat: customer.alamat,
          kurir: (delivery.kurir || '').trim(),
          resi: (delivery.resi || '').trim(),
          catatan: (delivery.catatan || '').trim()
        },
        statusBayar: 'belum_bayar',
        statusKirim: current.statusKirim,
        saleId: current.saleId,
        kasir: kasir || current.kasir,
        batal: current.batal,
        batalAlasan: current.batalAlasan,
        diubah: now
      };

      stores.deliveryOrders.put(updatedOrder);
    };
    getReq.onerror = () => tx.abort();
  });

  return updatedOrder;
}

/**
 * Lunasi pending delivery order -> simpan penjualan resmi (potong stok, masuk shift & laporan).
 */
export async function lunasiPendingDelivery(orderId, { shiftId, pembayaran, kasir }) {
  const order = await getPendingDelivery(orderId);
  if (!order) throw new Error('Order delivery tidak ditemukan');
  if (order.batal) throw new Error('Order delivery sudah dibatalkan');
  if (order.statusBayar !== 'belum_bayar') throw new Error('Order delivery sudah lunas');

  const { sale: savedSale, order: updatedOrder } = await lunasiPenjualanDelivery(order.id, {
    shiftId,
    items: order.items,
    diskonNota: order.diskonNota,
    ongkir: order.ongkir,
    tipeOrder: 'delivery',
    delivery: {
      ...order.delivery,
      statusKirim: 'diproses',
      pendingOrderId: order.id,
      noOrder: order.noOrder
    },
    pembayaran,
    kasir: kasir || order.kasir
  });

  return { sale: savedSale, order: updatedOrder };
}

/** Batalkan pending delivery order (tidak hapus record, hanya tandai batal). */
export async function batalkanPendingDelivery(orderId, alasan = 'Dibatalkan') {
  const order = await getPendingDelivery(orderId);
  if (!order) throw new Error('Order delivery tidak ditemukan');
  if (order.statusBayar === 'lunas') {
    throw new Error('Order sudah lunas; batalkan lewat void penjualan');
  }

  const updated = {
    ...order,
    batal: true,
    batalAlasan: alasan || 'Dibatalkan',
    statusKirim: 'batal'
  };

  await put('deliveryOrders', updated);
  return updated;
}

export async function getPendingDelivery(orderId) {
  return getByKey('deliveryOrders', orderId);
}

/** Ambil daftar semua order delivery: { pending, paid } memakai index (tanpa full-scan sales/deliveryOrders). */
export async function listDeliverySemua({ includeBatal = false } = {}) {
  const [unpaidOrders, deliverySales] = await Promise.all([
    getByIndex('deliveryOrders', 'statusBayar', 'belum_bayar'),
    getByIndex('sales', 'tipeOrder', 'delivery')
  ]);

  const pending = (Array.isArray(unpaidOrders) ? unpaidOrders : [])
    .filter(o => includeBatal || !o.batal)
    .sort((a, b) => (b.tanggal || 0) - (a.tanggal || 0));

  const paid = (Array.isArray(deliverySales) ? deliverySales : [])
    .filter(s => !s.void)
    .sort((a, b) => (b.tanggal || 0) - (a.tanggal || 0));

  return { pending, paid };
}

/** Jumlah order delivery belum bayar aktif (query index statusBayar, tanpa full-scan). */
export async function countPendingDelivery() {
  const unpaidOrders = await getByIndex('deliveryOrders', 'statusBayar', 'belum_bayar');
  return (Array.isArray(unpaidOrders) ? unpaidOrders : []).filter(o => !o.batal).length;
}
