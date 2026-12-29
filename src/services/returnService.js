// returnService — retur penjualan lintas shift / sebagian (RET-YYMM-NNNN)
import { openDB, getByIndex, transaction, generateId, formatNomorDokumen, getPeriode } from '../data/db.js';
import { nextCounterSeq } from '../core/checkout.js';
import { hitungRingkasanRetur } from '../core/returns.js';

const METODE_REFUND_VALID = new Set(['tunai', 'transfer', 'qris', 'kartu']);

function advanceMetaCounter(counter, defaultPrefix, periode, resetBulanan) {
  const prevPeriode = counter?.periode || counter?.bulanTerakhir || '';
  const prevNext = Number.isSafeInteger(counter?.next) && counter.next >= 1
    ? counter.next
    : (Number.isSafeInteger(counter?.terakhir) && counter.terakhir >= 0 ? counter.terakhir + 1 : 1);
  const { seq, next } = nextCounterSeq({ periode: prevPeriode, next: prevNext }, periode, resetBulanan);
  const prefix = counter?.prefix || defaultPrefix;
  const noDokumen = formatNomorDokumen(prefix, periode, seq);
  const nextCounterValue = {
    ...(counter || {}),
    prefix,
    resetBulanan,
    terakhir: seq,
    bulanTerakhir: periode,
    periode,
    next
  };
  return { noDokumen, nextCounterValue };
}

/**
 * Buat retur penjualan (penuh/sebagian, boleh lintas shift).
 * - Shift berjalan WAJIB open (refund tunai keluar dari shift berjalan, TIDAK mengubah shift lama).
 * - Item kondisi 'layak' menambah stok + menulis stockMoves (tipe 'retur', INV-6).
 * - Item kondisi 'rusak' tidak menambah stok jual (tetap dicatat di store returns).
 * - Jika metodeRefund === 'tunai' && totalRefund > 0: otomatis tulis cashflow keluar kategori 'retur_penjualan'.
 */
export async function buatReturPenjualan({
  saleId,
  shiftId,
  items,
  metodeRefund = 'tunai',
  alasan = '',
  kasir = ''
}) {
  if (!saleId) throw new Error('saleId wajib diisi');
  if (!shiftId) throw new Error('shiftId wajib diisi (buka shift terlebih dahulu)');
  if (!METODE_REFUND_VALID.has(metodeRefund)) {
    throw new Error(`Metode refund tidak valid: ${metodeRefund}`);
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Minimal 1 item retur wajib dipilih');
  }

  const now = Date.now();
  const periode = getPeriode(now);
  let savedReturn = null;

  await transaction(
    ['shifts', 'sales', 'returns', 'products', 'stockMoves', 'meta', 'cashflow'],
    'readwrite',
    (stores, tx) => {
      const shiftReq = stores.shifts.get(shiftId);
      shiftReq.onerror = () => tx.abort();
      shiftReq.onsuccess = () => {
        const shift = shiftReq.result;
        if (!shift || shift.status !== 'open') {
          tx._abortError = new Error('Shift tidak terbuka atau sudah ditutup');
          tx.abort();
          return;
        }

        const saleReq = stores.sales.get(saleId);
        saleReq.onerror = () => tx.abort();
        saleReq.onsuccess = () => {
          const sale = saleReq.result;
          if (!sale) {
            tx._abortError = new Error('Transaksi penjualan tidak ditemukan');
            tx.abort();
            return;
          }
          if (sale.void) {
            tx._abortError = new Error('Transaksi yang sudah void tidak dapat diretur');
            tx.abort();
            return;
          }

          const existingReq = stores.returns.index('saleId').getAll(saleId);
          existingReq.onerror = () => tx.abort();
          existingReq.onsuccess = () => {
            const existingReturns = Array.isArray(existingReq.result) ? existingReq.result : [];
            let ringkasan;
            try {
              ringkasan = hitungRingkasanRetur({
                sale,
                returnItems: items,
                existingReturns
              });
            } catch (err) {
              tx._abortError = err;
              tx.abort();
              return;
            }

            const counterReq = stores.meta.get('counterRetur');
            counterReq.onerror = () => tx.abort();
            counterReq.onsuccess = () => {
              const resetReq = stores.meta.get('resetStrukBulanan');
              resetReq.onerror = () => tx.abort();
              resetReq.onsuccess = () => {
                const counter = counterReq.result?.value || {
                  prefix: 'RET',
                  resetBulanan: true,
                  terakhir: 0,
                  bulanTerakhir: null
                };
                const resetBulanan = resetReq.result?.value ?? counter.resetBulanan ?? true;
                const { noDokumen: noRetur, nextCounterValue } = advanceMetaCounter(
                  counter,
                  'RET',
                  periode,
                  resetBulanan
                );
                stores.meta.put({ key: 'counterRetur', value: nextCounterValue });

                const returId = generateId('ret');
                const layakItems = ringkasan.items.filter(it => it.kondisi === 'layak');
                let idx = 0;

                const finishSave = () => {
                  savedReturn = {
                    id: returId,
                    noRetur,
                    tanggal: now,
                    shiftId,
                    saleId: sale.id,
                    noStruk: sale.noStruk,
                    items: ringkasan.items,
                    totalQty: ringkasan.totalQty,
                    totalRefund: ringkasan.totalRefund,
                    totalHppReturLayak: ringkasan.totalHppReturLayak,
                    totalHppReturRusak: ringkasan.totalHppReturRusak,
                    metodeRefund,
                    alasan: String(alasan || '').trim(),
                    kasir: String(kasir || shift.kasir || '').trim()
                  };
                  stores.returns.put(savedReturn);

                  if (metodeRefund === 'tunai' && ringkasan.totalRefund > 0) {
                    stores.cashflow.put({
                      id: generateId('cf'),
                      shiftId,
                      tanggal: now,
                      jenis: 'keluar',
                      kategori: 'retur_penjualan',
                      nominal: ringkasan.totalRefund,
                      keterangan: `Retur ${noRetur} (${sale.noStruk})`,
                      tunai: true,
                      refId: returId,
                      refNo: noRetur
                    });
                  }
                };

                const restoreNextLayak = () => {
                  if (idx >= layakItems.length) {
                    finishSave();
                    return;
                  }
                  const item = layakItems[idx++];
                  const prodReq = stores.products.get(item.produkId);
                  prodReq.onerror = () => tx.abort();
                  prodReq.onsuccess = () => {
                    const produk = prodReq.result;
                    if (!produk) {
                      tx._abortError = new Error(`Produk tidak ditemukan: ${item.nama || item.produkId}`);
                      tx.abort();
                      return;
                    }
                    produk.stok = (Number(produk.stok) || 0) + item.qty;
                    produk.diubah = now;
                    stores.products.put(produk);
                    stores.stockMoves.put({
                      id: generateId('stk'),
                      produkId: produk.id,
                      tanggal: now,
                      tipe: 'retur',
                      qty: item.qty,
                      saldoSesudah: produk.stok,
                      refId: returId,
                      refNo: noRetur,
                      catatan: `Retur ${noRetur} (${sale.noStruk})`
                    });
                    restoreNextLayak();
                  };
                };

                restoreNextLayak();
              };
            };
          };
        };
      };
    }
  );

  return savedReturn;
}

/**
 * Daftar retur penjualan dengan filter opsional saleId / shiftId / rentang tanggal (urut terbaru dulu).
 */
export async function listReturPenjualan({ saleId, shiftId, dariTanggal, sampaiTanggal } = {}) {
  const db = await openDB();
  const hasDari = dariTanggal !== null && dariTanggal !== undefined && Number.isFinite(Number(dariTanggal));
  const hasSampai = sampaiTanggal !== null && sampaiTanggal !== undefined && Number.isFinite(Number(sampaiTanggal));
  const dariNum = hasDari ? Number(dariTanggal) : null;
  const sampaiNum = hasSampai ? Number(sampaiTanggal) : null;

  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction('returns', 'readonly');
    const store = tx.objectStore('returns');
    let req;
    if (saleId) {
      req = store.index('saleId').getAll(saleId);
    } else if (shiftId) {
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

  return rows
    .filter(r => {
      if (!r) return false;
      if (saleId && shiftId && r.shiftId !== shiftId) return false;
      if ((saleId || shiftId) && hasDari && Number(r.tanggal) < dariNum) return false;
      if ((saleId || shiftId) && hasSampai && Number(r.tanggal) > sampaiNum) return false;
      return true;
    })
    .sort((a, b) => (Number(b.tanggal) || 0) - (Number(a.tanggal) || 0));
}

/**
 * Ambil seluruh catatan retur untuk satu transaksi penjualan.
 */
export async function getReturBySale(saleId) {
  if (!saleId) return [];
  const rows = await getByIndex('returns', 'saleId', saleId);
  return (Array.isArray(rows) ? rows : []).sort((a, b) => (Number(b.tanggal) || 0) - (Number(a.tanggal) || 0));
}
