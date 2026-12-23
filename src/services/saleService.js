import { getByKey, transaction, generateId, formatNomorDokumen, getPeriode } from '../data/db.js';
import { validateDeliveryInput, nextCounterSeq } from '../core/checkout.js';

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

export async function simpanPenjualan({
  shiftId,
  items,
  diskonNota = 0,
  ongkir = 0,
  tipeOrder = 'walkin',
  delivery = null,
  pembayaran,
  kasir,
  pendingOrderId = null
}) {
  if (!shiftId) throw new Error('shiftId wajib (INV-5)');
  items = itemsValid(items);
  diskonNota = money(diskonNota, 'diskon nota');
  ongkir = money(ongkir, 'ongkir');
  if (tipeOrder !== 'walkin' && tipeOrder !== 'delivery') {
    throw new Error('tipeOrder tidak valid');
  }
  let deliverySnapshot = null;
  if (tipeOrder === 'delivery') {
    const valid = validateDeliveryInput({ ...(delivery || {}), ongkir });
    if (!valid.ok) throw new Error(valid.message);
    deliverySnapshot = {
      customerId: delivery.customerId || null,
      nama: delivery.nama.trim(),
      telepon: (delivery.telepon || '').trim(),
      alamat: delivery.alamat.trim(),
      kurir: (delivery.kurir || '').trim(),
      resi: (delivery.resi || '').trim(),
      catatan: (delivery.catatan || '').trim(),
      statusKirim: delivery.statusKirim || 'diproses',
      pendingOrderId: delivery.pendingOrderId || null,
      noOrder: delivery.noOrder || null
    };
  }
  pembayaran = Array.isArray(pembayaran) ? pembayaran.map(p => ({ ...p, jumlah: money(p.jumlah, 'jumlah pembayaran') })) : [];
  const totalBruto = items.reduce((sum, item) => sum + item.subtotal, 0);
  if (diskonNota > totalBruto) throw new Error('diskon nota melebihi subtotal');
  const totalNetto = totalBruto - diskonNota + ongkir;
  const dibayar = pembayaran.reduce((sum, p) => sum + p.jumlah, 0);
  if (dibayar < totalNetto) throw new Error('Pembayaran kurang');

  const now = Date.now();
  const periode = getPeriode(now);
  let savedSale;
  let updatedOrder = null;
  const storeNames = ['sales', 'products', 'stockMoves', 'meta', 'shifts'];
  if (pendingOrderId) storeNames.push('deliveryOrders');

  await transaction(storeNames, 'readwrite', (stores, tx) => {
    const orderReq = pendingOrderId ? stores.deliveryOrders.get(pendingOrderId) : null;
    const startShiftCheck = (currentOrder) => {
    const shiftReq = stores.shifts.get(shiftId);
    shiftReq.onsuccess = () => {
      if (!shiftReq.result || shiftReq.result.status !== 'open') {
        tx._abortError = new Error('Shift tidak terbuka atau sudah ditutup');
        tx.abort();
        return;
      }
      const counterReq = stores.meta.get('counterStruk');
      counterReq.onsuccess = () => {
        const resetReq = stores.meta.get('resetStrukBulanan');
        resetReq.onsuccess = () => {
          const counter = counterReq.result?.value || { periode: '', next: 1 };
          const resetBulanan = resetReq.result?.value ?? true;
          const { seq, next } = nextCounterSeq(counter, periode, resetBulanan);
          const noStruk = formatNomorDokumen('TRX', periode, seq);
          stores.meta.put({ key: 'counterStruk', value: { periode, next } });
          savedSale = {
            id: generateId('sal'), noStruk, shiftId, tanggal: now, items, diskonNota,
            ongkir, tipeOrder, ...(deliverySnapshot ? { delivery: deliverySnapshot } : {}),
            totalBruto, totalNetto, pembayaran, dibayar, kembalian: dibayar - totalNetto,
            void: false, voidAlasan: null, kasir
          };
          stores.sales.put(savedSale);
          processStock(stores, tx, items, savedSale, now, false);
          if (currentOrder) {
            updatedOrder = {
              ...currentOrder,
              statusBayar: 'lunas',
              statusKirim: 'diproses',
              saleId: savedSale.id,
              dilunasiPada: now
            };
            stores.deliveryOrders.put(updatedOrder);
          }
        };
        resetReq.onerror = () => tx.abort();
      };
      counterReq.onerror = () => tx.abort();
    };
    shiftReq.onerror = () => tx.abort();
    };
    if (!orderReq) {
      startShiftCheck(null);
      return;
    }
    orderReq.onsuccess = () => {
      const currentOrder = orderReq.result;
      if (!currentOrder) {
        tx._abortError = new Error('Order delivery tidak ditemukan');
        tx.abort();
        return;
      }
      if (currentOrder.batal) {
        tx._abortError = new Error('Order delivery sudah dibatalkan');
        tx.abort();
        return;
      }
      if (currentOrder.statusBayar !== 'belum_bayar') {
        tx._abortError = new Error('Order delivery sudah lunas');
        tx.abort();
        return;
      }
      startShiftCheck(currentOrder);
    };
    orderReq.onerror = () => tx.abort();
  });
  if (pendingOrderId) {
    Object.defineProperty(savedSale, '_updatedOrder', { value: updatedOrder, enumerable: false });
  }
  return savedSale;
}

/** Pelunasan delivery atomik: sale + stok + counter + update order dalam satu transaksi. */
export async function lunasiPenjualanDelivery(pendingOrderId, params) {
  const sale = await simpanPenjualan({ ...params, pendingOrderId });
  return { sale, order: sale._updatedOrder };
}

export async function updateStatusDelivery(saleId, { statusKirim, resi } = {}) {
  const validStatus = ['diproses', 'dikirim', 'selesai'];
  if (statusKirim !== undefined && statusKirim !== null && !validStatus.includes(statusKirim)) {
    throw new Error('Status kirim tidak valid');
  }
  const sale = await getPenjualan(saleId);
  if (!sale) throw new Error('Penjualan tidak ditemukan');
  if (sale.tipeOrder !== 'delivery' && !sale.delivery) {
    throw new Error('Bukan transaksi delivery');
  }

  await transaction(['sales'], 'readwrite', (stores, tx) => {
    const req = stores.sales.get(saleId);
    req.onsuccess = () => {
      const current = req.result;
      if (!current) { tx.abort(); return; }
      const delivery = { ...(current.delivery || {}) };
      if (statusKirim !== undefined && statusKirim !== null) {
        delivery.statusKirim = statusKirim;
      }
      if (resi !== undefined) {
        delivery.resi = String(resi || '').trim();
      }
      current.delivery = delivery;
      stores.sales.put(current);
    };
    req.onerror = () => tx.abort();
  });

  return getPenjualan(saleId);
}

function processStock(stores, tx, items, sale, now, restore) {
  let index = 0;
  const next = () => {
    if (index >= items.length) return;
    const item = items[index++];
    const req = stores.products.get(item.produkId);
    req.onsuccess = () => {
      const produk = req.result;
      if (!produk) {
        tx._abortError = new Error(`Produk tidak ditemukan: ${item.nama || item.produkId}`);
        tx.abort();
        return;
      }
      const qty = restore ? item.qty : -item.qty;
      produk.stok += qty;
      produk.diubah = now;
      stores.products.put(produk);
      stores.stockMoves.put({ id: generateId('stk'), produkId: produk.id, tanggal: now,
        tipe: restore ? 'void' : 'jual', qty, saldoSesudah: produk.stok, refId: sale.id,
        refNo: sale.noStruk, catatan: `${restore ? 'Void' : 'Jual'} ${sale.noStruk}` });
      next();
    };
    req.onerror = () => tx.abort();
  };
  next();
}

export async function voidPenjualan(saleId, alasan, refundStatus = 'pending') {
  if (!['pending', 'selesai'].includes(refundStatus)) {
    throw new Error('Status refund tidak valid');
  }
  const sale = await getPenjualan(saleId);
  if (!sale) throw new Error('Penjualan tidak ditemukan');
  if (sale.void) throw new Error('Sudah void');
  const now = Date.now();
  await transaction(['sales', 'products', 'stockMoves', 'shifts'], 'readwrite', (stores, tx) => {
    const req = stores.sales.get(saleId);
    req.onsuccess = () => {
      const current = req.result;
      if (!current || current.void) {
        tx._abortError = new Error('Penjualan tidak ditemukan atau sudah void');
        tx.abort();
        return;
      }
      const shiftReq = stores.shifts.get(current.shiftId);
      shiftReq.onsuccess = () => {
        if (!shiftReq.result || shiftReq.result.status !== 'open') {
          tx._abortError = new Error('Tidak bisa void transaksi karena shift sudah ditutup');
          tx.abort();
          return;
        }
        current.void = true;
        current.voidAlasan = String(alasan || '').trim() || 'Dibatalkan';
        const tunaiDibayar = (current.pembayaran || [])
          .filter(p => p.metode === 'tunai')
          .reduce((sum, p) => sum + p.jumlah, 0);
        current.refund = {
          pembayaran: (current.pembayaran || []).map(p => ({ ...p })),
          tunai: Math.max(0, tunaiDibayar - (current.kembalian || 0)),
          total: current.totalNetto,
          status: refundStatus,
          dilakukanPada: refundStatus === 'selesai' ? now : null,
          catatan: ''
        };
        stores.sales.put(current);
        processStock(stores, tx, current.items || [], current, now, true);
      };
      shiftReq.onerror = () => tx.abort();
    };
    req.onerror = () => tx.abort();
  });
  return getPenjualan(saleId);
}

export async function listPenjualan({ shiftId, dariTanggal, sampaiTanggal, includeVoid = false } = {}) {
  const db = await import('../data/db.js').then(m => m.openDB());
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sales', 'readonly');
    const store = tx.objectStore('sales');
    const req = shiftId ? store.index('shiftId').getAll(shiftId)
      : dariTanggal && sampaiTanggal ? store.index('tanggal').getAll(IDBKeyRange.bound(dariTanggal, sampaiTanggal)) : store.getAll();
    req.onsuccess = () => {
      let sales = req.result;
      if (!includeVoid) sales = sales.filter(s => !s.void);
      resolve(sales.sort((a, b) => b.tanggal - a.tanggal));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getPenjualan(id) { return getByKey('sales', id); }
