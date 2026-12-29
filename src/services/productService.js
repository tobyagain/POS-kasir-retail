// productService — CRUD produk
import { getByKey, getAll, getByIndex, transaction, generateId } from '../data/db.js';
import { normalizeWholesaleTiers } from '../core/wholesale.js';

function parseNonNegativeInt(value, fieldName) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`${fieldName} harus bilangan bulat >= 0`);
    }
    return value;
  }
  const str = String(value).trim();
  if (!str) return 0;
  if (str.startsWith('-')) {
    throw new Error(`${fieldName} tidak boleh negatif`);
  }
  const digits = str.replace(/\D/g, '');
  if (!digits) {
    throw new Error(`${fieldName} tidak valid`);
  }
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`${fieldName} harus bilangan bulat >= 0`);
  }
  return n;
}

// Buat produk baru (atomik: validasi duplikat barcode non-kosong + simpan)
export async function buatProduk({ barcode, nama, kategori, satuan, hargaJual, stokMin, hpp = 0, hargaGrosir = [] }) {
  const cleanNama = String(nama ?? '').trim();
  if (!cleanNama) throw new Error('Nama produk wajib diisi');

  const cleanBarcode = String(barcode ?? '').trim();
  const parsedHargaJual = parseNonNegativeInt(hargaJual, 'Harga jual');
  const parsedHpp = parseNonNegativeInt(hpp, 'HPP');
  const parsedStokMin = parseNonNegativeInt(stokMin, 'Stok minimum');

  const now = Date.now();
  const produk = {
    id: generateId('prd'),
    barcode: cleanBarcode,
    nama: cleanNama,
    kategori: String(kategori ?? '').trim(),
    satuan: String(satuan ?? '').trim() || 'pcs',
    hargaJual: parsedHargaJual,
    hargaGrosir: normalizeWholesaleTiers(hargaGrosir),
    hpp: parsedHpp,       // default 0 (atau HPP patokan saat import saldo awal stok=0)
    stok: 0,              // stok diubah via mutasi, bukan input
    stokMin: parsedStokMin,
    aktif: true,
    dibuat: now,
    diubah: now
  };

  await transaction(['products'], 'readwrite', (stores, tx) => {
    if (!cleanBarcode) {
      stores.products.put(produk);
      return;
    }
    const req = stores.products.index('barcode').getAll(cleanBarcode);
    req.onerror = () => tx.abort();
    req.onsuccess = () => {
      const existing = Array.isArray(req.result) ? req.result : [];
      if (existing.length > 0) {
        tx._abortError = new Error(`Barcode "${cleanBarcode}" sudah digunakan produk lain (${existing[0].nama})`);
        tx.abort();
        return;
      }
      stores.products.put(produk);
    };
  });

  return produk;
}

// Update produk (hanya field yang boleh diubah manual: nama, harga, kategori, stokMin, aktif)
// stok & HPP tidak boleh diubah langsung — harus lewat barang masuk / opname
export async function updateProduk(id, { barcode, nama, kategori, satuan, hargaJual, stokMin, aktif, hargaGrosir }) {
  const cleanNama = nama !== undefined ? String(nama ?? '').trim() : undefined;
  if (cleanNama !== undefined && !cleanNama) throw new Error('Nama produk wajib diisi');

  const cleanBarcode = barcode !== undefined ? String(barcode ?? '').trim() : undefined;
  const parsedHargaJual = hargaJual !== undefined ? parseNonNegativeInt(hargaJual, 'Harga jual') : undefined;
  const parsedStokMin = stokMin !== undefined ? parseNonNegativeInt(stokMin, 'Stok minimum') : undefined;

  let updated = null;
  await transaction(['products'], 'readwrite', (stores, tx) => {
    const getReq = stores.products.get(id);
    getReq.onerror = () => tx.abort();
    getReq.onsuccess = () => {
      const produk = getReq.result;
      if (!produk) {
        tx._abortError = new Error('Produk tidak ditemukan');
        tx.abort();
        return;
      }

      const applyAndPut = () => {
        if (cleanBarcode !== undefined) produk.barcode = cleanBarcode;
        if (cleanNama !== undefined) produk.nama = cleanNama;
        if (kategori !== undefined) produk.kategori = String(kategori ?? '').trim();
        if (satuan !== undefined) produk.satuan = String(satuan ?? '').trim() || 'pcs';
        if (parsedHargaJual !== undefined) produk.hargaJual = parsedHargaJual;
        if (hargaGrosir !== undefined) produk.hargaGrosir = normalizeWholesaleTiers(hargaGrosir);
        if (parsedStokMin !== undefined) produk.stokMin = parsedStokMin;
        if (aktif !== undefined) produk.aktif = aktif;
        produk.diubah = Date.now();
        updated = produk;
        stores.products.put(produk);
      };

      if (cleanBarcode !== undefined && cleanBarcode !== '' && cleanBarcode !== produk.barcode) {
        const dupReq = stores.products.index('barcode').getAll(cleanBarcode);
        dupReq.onerror = () => tx.abort();
        dupReq.onsuccess = () => {
          const matches = Array.isArray(dupReq.result) ? dupReq.result : [];
          const conflict = matches.find(p => p.id !== id);
          if (conflict) {
            tx._abortError = new Error(`Barcode "${cleanBarcode}" sudah digunakan produk lain (${conflict.nama})`);
            tx.abort();
            return;
          }
          applyAndPut();
        };
      } else {
        applyAndPut();
      }
    };
  });

  return updated;
}

// Cari produk by barcode — untuk kasir scan
export async function cariByBarcode(barcode) {
  const q = String(barcode ?? '').trim();
  if (!q) return null;
  const hasil = await getByIndex('products', 'barcode', q);
  return hasil.find(p => p.aktif) || null; // hanya produk aktif
}

// Cari produk by nama (substring case-insensitive) — untuk kasir search
export async function cariByNama(query) {
  const lower = String(query ?? '').trim().toLowerCase();
  if (!lower) return [];
  const semua = await getAll('products');
  return semua.filter(p => p.aktif && p.nama.toLowerCase().includes(lower));
}

// List semua produk (filter opsional)
export async function listProduk({ aktif, kategori } = {}) {
  let produk = await getAll('products');
  if (aktif !== undefined) produk = produk.filter(p => p.aktif === aktif);
  if (kategori) produk = produk.filter(p => p.kategori === kategori);
  return produk.sort((a, b) => a.nama.localeCompare(b.nama));
}

// Get satu produk
export async function getProduk(id) {
  return getByKey('products', id);
}

// Nonaktifkan produk (soft delete — tidak hapus fisik, INV-6)
export async function nonaktifkanProduk(id) {
  return updateProduk(id, { aktif: false });
}

/**
 * Simpan banyak produk sekaligus (mis. hasil import CSV) dalam 1 transaksi IDB atomik
 * atas `['products', 'stockMoves']`.
 * - Validasi nama, angka non-negatif, dan duplikat barcode (baik terhadap DB maupun antar-item di batch).
 * - Jika `stok > 0`, menulis mutasi `stockMoves` tipe `'masuk'` untuk saldo awal (INV-6).
 * @param {Array<object>} items
 * @returns {Promise<{ inserted: Array<object>, insertedCount: number, skipped: number, errors: Array<{ index: number, nama: string, reason: string }>, saldoAwalCount: number }>}
 */
export async function buatProdukBatch(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return { inserted: [], insertedCount: 0, skipped: 0, errors: [], saldoAwalCount: 0 };
  }

  const now = Date.now();
  const inserted = [];
  const errors = [];
  let skipped = 0;
  let saldoAwalCount = 0;

  await transaction(['products', 'stockMoves'], 'readwrite', (stores, tx) => {
    const existingReq = stores.products.getAll();
    existingReq.onerror = () => tx.abort();
    existingReq.onsuccess = () => {
      const existing = Array.isArray(existingReq.result) ? existingReq.result : [];
      const barcodeSet = new Set(
        existing
          .map(p => String(p?.barcode ?? '').trim())
          .filter(Boolean)
      );

      for (let i = 0; i < items.length; i++) {
        const raw = items[i];
        if (!raw || typeof raw !== 'object') {
          skipped++;
          errors.push({ index: i, nama: '', reason: 'Format item tidak valid' });
          continue;
        }

        const cleanNama = String(raw.nama ?? '').trim();
        if (!cleanNama) {
          skipped++;
          errors.push({ index: i, nama: '', reason: 'Nama produk wajib diisi' });
          continue;
        }

        const cleanBarcode = String(raw.barcode ?? '').trim();
        if (cleanBarcode && barcodeSet.has(cleanBarcode)) {
          skipped++;
          errors.push({ index: i, nama: cleanNama, reason: `Barcode "${cleanBarcode}" duplikat` });
          continue;
        }

        let parsedHargaJual;
        let parsedStokMin;
        let parsedHpp;
        let parsedStok;
        try {
          parsedHargaJual = parseNonNegativeInt(raw.hargaJual, 'Harga jual');
          parsedStokMin = parseNonNegativeInt(raw.stokMin, 'Stok minimum');
          parsedHpp = parseNonNegativeInt(raw.hpp ?? 0, 'HPP');
          parsedStok = parseNonNegativeInt(raw.stok ?? 0, 'Stok awal');
        } catch (err) {
          skipped++;
          errors.push({ index: i, nama: cleanNama, reason: err.message });
          continue;
        }

        const produk = {
          id: generateId('prd'),
          barcode: cleanBarcode,
          nama: cleanNama,
          kategori: String(raw.kategori ?? '').trim(),
          satuan: String(raw.satuan ?? '').trim() || 'pcs',
          hargaJual: parsedHargaJual,
          hargaGrosir: normalizeWholesaleTiers(raw.hargaGrosir),
          hpp: parsedHpp,
          stok: parsedStok,
          stokMin: parsedStokMin,
          aktif: true,
          dibuat: now,
          diubah: now
        };

        stores.products.put(produk);
        if (cleanBarcode) barcodeSet.add(cleanBarcode);

        if (parsedStok > 0) {
          stores.stockMoves.put({
            id: generateId('stk'),
            produkId: produk.id,
            tanggal: now,
            tipe: 'masuk',
            qty: parsedStok,
            saldoSesudah: parsedStok,
            refId: null,
            refNo: 'IMPORT-CSV',
            catatan: 'Saldo awal (Import CSV)'
          });
          saldoAwalCount++;
        }

        inserted.push(produk);
      }
    };
  });

  return {
    inserted,
    insertedCount: inserted.length,
    skipped,
    errors,
    saldoAwalCount
  };
}
