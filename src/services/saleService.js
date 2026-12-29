import { openDB, getByKey, transaction, generateId, formatNomorDokumen, getPeriode } from '../data/db.js';
import { validateDeliveryInput, nextCounterSeq, hitungKembalianTunai } from '../core/checkout.js';

const METODE_PEMBAYARAN_VALID = new Set(['tunai', 'qris', 'transfer', 'kartu']);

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
    const hppSnapshot = item.hppSnapshot === undefined || item.hppSnapshot === null
      ? 0
      : money(item.hppSnapshot, 'HPP');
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
  customerId = null,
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
  if (!Array.isArray(pembayaran)) {
    throw new Error('Pembayaran harus berupa array');
  }
  pembayaran = pembayaran.map(p => {
    if (!p || typeof p !== 'object' || !METODE_PEMBAYARAN_VALID.has(p.metode)) {
      throw new Error(`Metode pembayaran tidak valid: ${p?.metode}`);
    }
    return { ...p, jumlah: money(p.jumlah, 'jumlah pembayaran') };
  });
  const totalBruto = items.reduce((sum, item) => sum + item.subtotal, 0);
  if (diskonNota > totalBruto) throw new Error('diskon nota melebihi subtotal');
  const totalNetto = totalBruto - diskonNota + ongkir;
  const dibayar = pembayaran.reduce((sum, p) => sum + p.jumlah, 0);
  if (dibayar < totalNetto) throw new Error('Pembayaran kurang');
  const kembalian = hitungKembalianTunai(pembayaran, totalNetto);
  const resolvedCustomerId = customerId || deliverySnapshot?.customerId || delivery?.customerId || null;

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

            const saleId = generateId('sal');
            const saleRef = { id: saleId, noStruk };

            // Baca produk & snapshot HPP aktual (INV-1) bersamaan dengan pemotongan stok
            processStock(stores, tx, items, saleRef, now, false, (resolvedItems) => {
              savedSale = {
                id: saleId,
                noStruk,
                shiftId,
                tanggal: now,
                items: resolvedItems,
                diskonNota,
                ongkir,
                tipeOrder,
                ...(resolvedCustomerId ? { customerId: resolvedCustomerId } : {}),
                ...(deliverySnapshot ? { delivery: deliverySnapshot } : {}),
                totalBruto,
                totalNetto,
                pembayaran,
                dibayar,
                kembalian,
                void: false,
                voidAlasan: null,
                kasir
              };
              stores.sales.put(savedSale);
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
            });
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

function processStock(stores, tx, items, sale, now, restore, onComplete = null) {
  let index = 0;
  const resolvedItems = [];
  const next = () => {
    if (index >= items.length) {
      if (typeof onComplete === 'function') onComplete(resolvedItems);
      return;
    }
    const item = items[index++];
    const req = stores.products.get(item.produkId);
    req.onsuccess = () => {
      const produk = req.result;
      if (!produk) {
        tx._abortError = new Error(`Produk tidak ditemukan: ${item.nama || item.produkId}`);
        tx.abort();
        return;
      }
      if (!restore) {
        const rawHpp = Number(produk.hpp);
        const liveHpp = Number.isSafeInteger(rawHpp) && rawHpp >= 0 ? rawHpp : item.hppSnapshot;
        resolvedItems.push({ ...item, hppSnapshot: liveHpp });
      }
      const qty = restore ? item.qty : -item.qty;
      produk.stok += qty;
      produk.diubah = now;
      stores.products.put(produk);
      stores.stockMoves.put({
        id: generateId('stk'),
        produkId: produk.id,
        tanggal: now,
        tipe: restore ? 'void' : 'jual',
        qty,
        saldoSesudah: produk.stok,
        refId: sale.id,
        refNo: sale.noStruk,
        catatan: `${restore ? 'Void' : 'Jual'} ${sale.noStruk}`
      });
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
  await transaction(['sales', 'products', 'stockMoves', 'shifts', 'deliveryOrders', 'returns'], 'readwrite', (stores, tx) => {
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
        const retReq = stores.returns.index('saleId').getAll(current.id);
        retReq.onerror = () => tx.abort();
        retReq.onsuccess = () => {
          const activeReturns = (Array.isArray(retReq.result) ? retReq.result : []).filter(r => r && !r.batal);
          if (activeReturns.length > 0) {
            tx._abortError = new Error('Transaksi sudah pernah diretur, tidak dapat di-void');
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

          // Sinkronkan status deliveryOrders terkait jika sale berasal dari order delivery
          const markOrderVoided = (ord) => {
            if (!ord) return;
            stores.deliveryOrders.put({
              ...ord,
              statusBayar: 'dibatalkan',
              statusKirim: 'batal',
              batal: true,
              batalAlasan: current.voidAlasan,
              voidedAt: now
            });
          };

          const pendingOrderId = current.delivery?.pendingOrderId || null;
          if (pendingOrderId) {
            const ordReq = stores.deliveryOrders.get(pendingOrderId);
            ordReq.onsuccess = () => {
              if (ordReq.result) markOrderVoided(ordReq.result);
            };
            ordReq.onerror = () => tx.abort();
          } else {
            const bySaleReq = stores.deliveryOrders.index('saleId').getAll(current.id);
            bySaleReq.onsuccess = () => {
              const matched = Array.isArray(bySaleReq.result) ? bySaleReq.result : [];
              for (const ord of matched) {
                markOrderVoided(ord);
              }
            };
            bySaleReq.onerror = () => tx.abort();
          }

          processStock(stores, tx, current.items || [], current, now, true);
        };
      };
      shiftReq.onerror = () => tx.abort();
    };
    req.onerror = () => tx.abort();
  });
  return getPenjualan(saleId);
}

export async function listPenjualan({ shiftId, dariTanggal, sampaiTanggal, includeVoid = false } = {}) {
  const db = await openDB();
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

/**
 * Cari transaksi lintas shift berdasarkan `noStruk` / nama pelanggan (`delivery.nama` / telepon / `noOrder`)
 * + filter `shiftId` dan/atau rentang tanggal, urut terbaru dulu, dibatasi `limit`.
 */
export async function cariPenjualan({
  query = '',
  shiftId = null,
  dariTanggal = null,
  sampaiTanggal = null,
  includeVoid = true,
  limit = 100
} = {}) {
  const db = await openDB();
  const hasDari = dariTanggal !== null && dariTanggal !== undefined && Number.isFinite(Number(dariTanggal));
  const hasSampai = sampaiTanggal !== null && sampaiTanggal !== undefined && Number.isFinite(Number(sampaiTanggal));
  const dariNum = hasDari ? Number(dariTanggal) : null;
  const sampaiNum = hasSampai ? Number(sampaiTanggal) : null;
  const maxLimit = Number.isInteger(limit) && limit > 0 ? limit : 100;

  const rawSales = await new Promise((resolve, reject) => {
    const tx = db.transaction('sales', 'readonly');
    const store = tx.objectStore('sales');
    let req;
    if (shiftId) {
      req = store.index('shiftId').getAll(shiftId);
    } else if (hasDari && hasSampai) {
      req = store.index('tanggal').getAll(IDBKeyRange.bound(dariNum, sampaiNum));
    } else if (hasDari) {
      req = store.index('tanggal').getAll(IDBKeyRange.lowerBound(dariNum));
    } else if (hasSampai) {
      req = store.index('tanggal').getAll(IDBKeyRange.upperBound(sampaiNum));
    } else {
      req = store.getAll();
    }
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error);
  });

  const q = String(query ?? '').trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

  const filtered = rawSales.filter(s => {
    if (!s) return false;
    if (!includeVoid && s.void) return false;
    if (shiftId && hasDari && Number(s.tanggal) < dariNum) return false;
    if (shiftId && hasSampai && Number(s.tanggal) > sampaiNum) return false;
    if (tokens.length > 0) {
      const haystack = [
        s.noStruk,
        s.delivery?.nama,
        s.delivery?.telepon,
        s.delivery?.noOrder,
        s.customerNama,
        s.kasir
      ].filter(Boolean).join(' ').toLowerCase();
      if (!tokens.every(t => haystack.includes(t))) return false;
    }
    return true;
  });

  return filtered
    .sort((a, b) => (Number(b.tanggal) || 0) - (Number(a.tanggal) || 0))
    .slice(0, maxLimit);
}

export async function getPenjualan(id) { return getByKey('sales', id); }
