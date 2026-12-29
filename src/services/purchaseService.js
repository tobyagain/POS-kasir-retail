// purchaseService — barang masuk, update stok+HPP, koreksi/retur pembelian, stockMoves
import { getByKey, transaction, generateId, formatNomorDokumen, getPeriode } from '../data/db.js';
import { hitungHppBaru, hitungKoreksiPembelian } from '../core/hpp.js';
import { hitungTotalPembelian } from '../core/purchase.js';
import { nextCounterSeq } from '../core/checkout.js';

function money(value, name) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} harus bilangan bulat rupiah >= 0`);
  return n;
}

function normalizeItems(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('Minimal 1 item');
  return items.map(item => {
    const qty = Number(item.qty);
    if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error('qty harus bilangan bulat > 0');
    const hargaBeli = money(item.hargaBeli, 'harga beli');
    return { ...item, qty, hargaBeli, subtotal: qty * hargaBeli };
  });
}

export async function simpanBarangMasuk({ supplier, items, catatan }) {
  if (!supplier || !String(supplier).trim()) throw new Error('Supplier wajib');
  items = normalizeItems(items);
  const now = Date.now();
  const periode = getPeriode(now);
  let savedPurchase;

  await transaction(['purchases', 'products', 'stockMoves', 'meta'], 'readwrite', (stores, tx) => {
    const counterReq = stores.meta.get('counterNota');
    counterReq.onerror = () => tx.abort();
    counterReq.onsuccess = () => {
      const resetReq = stores.meta.get('resetStrukBulanan');
      resetReq.onerror = () => tx.abort();
      resetReq.onsuccess = () => {
        const counter = counterReq.result?.value || { periode: '', next: 1 };
        const resetBulanan = resetReq.result?.value ?? true;
        const { seq, next } = nextCounterSeq(counter, periode, resetBulanan);
        const noNota = formatNomorDokumen('BM', periode, seq);
        stores.meta.put({ key: 'counterNota', value: { periode, next } });

        savedPurchase = {
          id: generateId('pur'), noNota, tanggal: now, supplier: String(supplier).trim(),
          items, total: hitungTotalPembelian(items), catatan: catatan || ''
        };
        stores.purchases.put(savedPurchase);

        let index = 0;
        const updateNext = () => {
          if (index >= items.length) return;
          const item = items[index++];
          const req = stores.products.get(item.produkId);
          req.onerror = () => tx.abort();
          req.onsuccess = () => {
            const produk = req.result;
            if (!produk) {
              tx._abortError = new Error(`Produk tidak ditemukan: ${item.nama || item.produkId}`);
              tx.abort();
              return;
            }
            const { hppBaru, stokBaru } = hitungHppBaru({
              stokLama: produk.stok ?? 0,
              hppLama: produk.hpp ?? 0,
              qtyMasuk: item.qty,
              hargaBeli: item.hargaBeli
            });
            produk.stok = stokBaru;
            produk.hpp = hppBaru;
            produk.diubah = now;
            stores.products.put(produk);
            stores.stockMoves.put({
              id: generateId('stk'), produkId: produk.id, tanggal: now, tipe: 'masuk',
              qty: item.qty, saldoSesudah: stokBaru, refId: savedPurchase.id, refNo: noNota,
              catatan: `Barang masuk dari ${savedPurchase.supplier}`
            });
            updateNext();
          };
        };
        updateNext();
      };
    };
  });
  return savedPurchase;
}

export async function listBarangMasuk({ dariTanggal, sampaiTanggal } = {}) {
  const db = await import('../data/db.js').then(m => m.openDB());
  return new Promise((resolve, reject) => {
    const tx = db.transaction('purchases', 'readonly');
    const store = tx.objectStore('purchases');
    const idx = store.index('tanggal');
    const req = dariTanggal && sampaiTanggal
      ? idx.getAll(IDBKeyRange.bound(dariTanggal, sampaiTanggal)) : store.getAll();
    req.onsuccess = () => resolve(req.result.sort((a, b) => b.tanggal - a.tanggal));
    req.onerror = () => reject(req.error);
  });
}

export async function getBarangMasuk(id) {
  return getByKey('purchases', id);
}

/**
 * Koreksi qty (bisa 0 untuk retur penuh) dan/atau harga beli pada nota barang masuk yang sudah tersimpan.
 * - 1 transaksi atomik readwrite atas ['purchases', 'products', 'stockMoves', 'meta'].
 * - Generate nomor dokumen RB-YYMM-NNNN dari meta.counterReturBeli.
 * - Hitung ulang stok & HPP lewat hitungKoreksiPembelian(), tulis stockMoves (termasuk saat hanya harga berubah).
 * - Append audit trail ke purchase.riwayatKoreksi tanpa menghapus record nota.
 */
export async function koreksiBarangMasuk({ purchaseId, items, alasan = '' }) {
  if (!purchaseId) throw new Error('purchaseId wajib diisi');
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Daftar item koreksi wajib diisi');
  }

  const normalizedIncoming = items.map(it => {
    if (!it || (!it.produkId && !Number.isSafeInteger(it.itemIndex))) {
      throw new Error('produkId atau itemIndex koreksi tidak valid');
    }
    const qty = Number(it.qty);
    if (!Number.isSafeInteger(qty) || qty < 0) {
      throw new Error('qty koreksi harus bilangan bulat >= 0');
    }
    const hargaBeli = money(it.hargaBeli, 'harga beli koreksi');
    const itemIndex = it.itemIndex !== undefined && it.itemIndex !== null ? Number(it.itemIndex) : null;
    if (itemIndex !== null && (!Number.isSafeInteger(itemIndex) || itemIndex < 0)) {
      throw new Error('itemIndex koreksi tidak valid');
    }
    return { itemIndex, produkId: it.produkId || null, qty, hargaBeli };
  });

  const now = Date.now();
  const periode = getPeriode(now);
  const cleanAlasan = String(alasan || '').trim();
  let updatedPurchase = null;
  let noKoreksi = '';
  let koreksiEntry = null;

  await transaction(['purchases', 'products', 'stockMoves', 'meta'], 'readwrite', (stores, tx) => {
    const purReq = stores.purchases.get(purchaseId);
    purReq.onerror = () => tx.abort();
    purReq.onsuccess = () => {
      const purchase = purReq.result;
      if (!purchase) {
        tx._abortError = new Error('Nota barang masuk tidak ditemukan');
        tx.abort();
        return;
      }

      const oldItems = Array.isArray(purchase.items) ? purchase.items : [];
      const patchByIndex = new Map();
      const unindexed = [];

      // 1. Cocokkan entri dengan itemIndex eksplisit terlebih dahulu (aman untuk duplikat produkId)
      for (const patch of normalizedIncoming) {
        if (patch.itemIndex !== null) {
          if (patch.itemIndex >= oldItems.length) {
            tx._abortError = new Error(`itemIndex koreksi (${patch.itemIndex}) di luar batas item nota`);
            tx.abort();
            return;
          }
          if (patch.produkId && oldItems[patch.itemIndex].produkId !== patch.produkId) {
            tx._abortError = new Error('produkId koreksi tidak cocok dengan baris nota');
            tx.abort();
            return;
          }
          patchByIndex.set(patch.itemIndex, patch);
        } else {
          unindexed.push(patch);
        }
      }

      // 2. Untuk entri tanpa itemIndex, cocokkan secara FIFO per produkId (tidak menimpa baris lain)
      if (unindexed.length > 0) {
        const availableIdxByProduk = new Map();
        oldItems.forEach((oldItem, idx) => {
          if (patchByIndex.has(idx)) return;
          const bucket = availableIdxByProduk.get(oldItem.produkId) || [];
          bucket.push(idx);
          availableIdxByProduk.set(oldItem.produkId, bucket);
        });
        for (const patch of unindexed) {
          const bucket = availableIdxByProduk.get(patch.produkId);
          if (bucket && bucket.length > 0) {
            const targetIdx = bucket.shift();
            patchByIndex.set(targetIdx, patch);
          }
        }
      }

      const changes = [];
      const nextItems = oldItems.map((oldItem, rowIdx) => {
        const patch = patchByIndex.get(rowIdx);
        if (!patch) return { ...oldItem };
        const qtyLama = Number(oldItem.qty || 0);
        const hargaBeliLama = Number(oldItem.hargaBeli || 0);
        const qtyBaru = patch.qty;
        const hargaBeliBaru = patch.hargaBeli;
        if (qtyBaru !== qtyLama || hargaBeliBaru !== hargaBeliLama) {
          changes.push({
            itemIndex: rowIdx,
            produkId: oldItem.produkId,
            nama: oldItem.nama || '',
            qtyLama,
            hargaBeliLama,
            qtyBaru,
            hargaBeliBaru
          });
        }
        return {
          ...oldItem,
          qty: qtyBaru,
          hargaBeli: hargaBeliBaru,
          subtotal: qtyBaru * hargaBeliBaru
        };
      });

      if (changes.length === 0) {
        tx._abortError = new Error('Tidak ada perubahan qty atau harga beli untuk dikoreksi');
        tx.abort();
        return;
      }

      const counterReq = stores.meta.get('counterReturBeli');
      counterReq.onerror = () => tx.abort();
      counterReq.onsuccess = () => {
        const resetReq = stores.meta.get('resetStrukBulanan');
        resetReq.onerror = () => tx.abort();
        resetReq.onsuccess = () => {
          const counter = counterReq.result?.value || {
            prefix: 'RB',
            resetBulanan: true,
            terakhir: 0,
            bulanTerakhir: null
          };
          const resetBulanan = resetReq.result?.value ?? counter.resetBulanan ?? true;
          const prevPeriode = counter.periode || counter.bulanTerakhir || '';
          const prevNext = Number.isSafeInteger(counter.next) && counter.next >= 1
            ? counter.next
            : (Number.isSafeInteger(counter.terakhir) && counter.terakhir >= 0 ? counter.terakhir + 1 : 1);
          const { seq, next } = nextCounterSeq({ periode: prevPeriode, next: prevNext }, periode, resetBulanan);
          const prefix = counter.prefix || 'RB';
          noKoreksi = formatNomorDokumen(prefix, periode, seq);

          stores.meta.put({
            key: 'counterReturBeli',
            value: {
              ...counter,
              prefix,
              resetBulanan,
              terakhir: seq,
              bulanTerakhir: periode,
              periode,
              next
            }
          });

          // Cache in-memory state produk dalam transaksi agar baris ber-produkId sama berurutan akurat
          const produkCache = new Map();
          const detailPerubahan = [];
          let idx = 0;

          const finishPurchase = () => {
            const newTotal = nextItems.reduce((sum, it) => sum + Number(it.subtotal || 0), 0);
            koreksiEntry = {
              noKoreksi,
              tanggal: now,
              alasan: cleanAlasan,
              totalSebelum: Number(purchase.total || 0),
              totalSesudah: newTotal,
              perubahan: detailPerubahan
            };
            const prevHistory = Array.isArray(purchase.riwayatKoreksi) ? purchase.riwayatKoreksi : [];
            updatedPurchase = {
              ...purchase,
              items: nextItems,
              total: newTotal,
              diubah: now,
              riwayatKoreksi: [...prevHistory, koreksiEntry]
            };
            stores.purchases.put(updatedPurchase);
          };

          const applyChangeToProduk = (ch, produk) => {
            const stokSaatIni = Number(produk.stok ?? 0);
            const hppSaatIni = Number(produk.hpp ?? 0);
            let hasil;
            try {
              hasil = hitungKoreksiPembelian({
                stokSaatIni,
                hppSaatIni,
                qtyLama: ch.qtyLama,
                hargaBeliLama: ch.hargaBeliLama,
                qtyBaru: ch.qtyBaru,
                hargaBeliBaru: ch.hargaBeliBaru
              });
            } catch (err) {
              tx._abortError = err;
              tx.abort();
              return false;
            }

            produk.stok = hasil.stokBaru;
            produk.hpp = hasil.hppBaru;
            produk.diubah = now;
            produkCache.set(produk.id, produk);
            stores.products.put(produk);

            const ket = cleanAlasan
              ? `Koreksi ${purchase.noNota}: ${cleanAlasan}`
              : `Koreksi ${purchase.noNota} (qty ${ch.qtyLama}→${ch.qtyBaru}, beli ${ch.hargaBeliLama}→${ch.hargaBeliBaru})`;

            stores.stockMoves.put({
              id: generateId('stk'),
              produkId: produk.id,
              tanggal: now,
              tipe: hasil.deltaQty < 0 ? 'retur_beli' : 'koreksi_beli',
              qty: hasil.deltaQty,
              saldoSesudah: hasil.stokBaru,
              refId: purchase.id,
              refNo: noKoreksi,
              keterangan: ket,
              catatan: ket
            });

            detailPerubahan.push({
              itemIndex: ch.itemIndex,
              produkId: produk.id,
              nama: ch.nama || produk.nama,
              qtyLama: ch.qtyLama,
              qtyBaru: ch.qtyBaru,
              hargaBeliLama: ch.hargaBeliLama,
              hargaBeliBaru: ch.hargaBeliBaru,
              stokSebelum: stokSaatIni,
              stokSesudah: hasil.stokBaru,
              hppSebelum: hppSaatIni,
              hppSesudah: hasil.hppBaru,
              deltaQty: hasil.deltaQty,
              selisihNilai: hasil.selisihNilai,
              peringatanStokTerjual: hasil.peringatanStokTerjual
            });
            return true;
          };

          const processNextChange = () => {
            if (idx >= changes.length) {
              finishPurchase();
              return;
            }
            const ch = changes[idx++];
            const cached = produkCache.get(ch.produkId);
            if (cached) {
              if (applyChangeToProduk(ch, cached)) processNextChange();
              return;
            }
            const prodReq = stores.products.get(ch.produkId);
            prodReq.onerror = () => tx.abort();
            prodReq.onsuccess = () => {
              const produk = prodReq.result;
              if (!produk) {
                tx._abortError = new Error(`Produk tidak ditemukan: ${ch.nama || ch.produkId}`);
                tx.abort();
                return;
              }
              if (applyChangeToProduk(ch, produk)) processNextChange();
            };
          };

          processNextChange();
        };
      };
    };
  });

  return { purchase: updatedPurchase, noKoreksi, koreksi: koreksiEntry };
}
