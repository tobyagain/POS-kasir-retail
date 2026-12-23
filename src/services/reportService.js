// reportService — orkestrasi laporan (ambil data, panggil core)
import { openDB, getByKey, put } from '../data/db.js';
import { invalidateCustomerCache } from './customerService.js';
import {
  labaKotor,
  labaBersih,
  produkTerlaris,
  omzetPerMetode,
  omzetBarang,
  totalOngkir,
  ringkasanDelivery,
  totalHpp,
  totalDiskonPenjualan,
  rincianProdukTerjual,
  rekapHarian,
  rincianTransaksi
} from '../core/reports.js';

// Laporan omzet & profit (rentang tanggal)
export async function laporanOmzetProfit(dariTanggal, sampaiTanggal) {
  const db = await openDB();

  // Ambil sales & cashflow
  const sales = await querySales(db, dariTanggal, sampaiTanggal);
  const cashflows = await queryCashflow(db, dariTanggal, sampaiTanggal);

  // Hitung
  const labaKotorValue = labaKotor(sales);
  const labaBersihValue = labaBersih(sales, cashflows);
  const totalHppValue = totalHpp(sales);
  const totalDiskonValue = totalDiskonPenjualan(sales);

  // Omzet per metode, dialokasi ke total netto agar kembalian tidak ikut omzet.
  const perMetode = omzetPerMetode(sales);

  const omzetBarangVal = omzetBarang(sales);
  const totalOngkirVal = totalOngkir(sales);
  const totalPenerimaan = omzetBarangVal + totalOngkirVal;
  const totalQty = sales.reduce((sum, s) =>
    sum + (Array.isArray(s.items) ? s.items : []).reduce((q, it) => q + Number(it.qty || 0), 0), 0);
  const pengeluaranOperasional = cashflows
    .filter(c => c.jenis === 'keluar' && c.kategori === 'operasional')
    .sort((a, b) => (b.tanggal || 0) - (a.tanggal || 0));

  return {
    periode: { dari: dariTanggal, sampai: sampaiTanggal },
    totalTransaksi: sales.length,
    totalQty,
    totalOmzet: omzetBarangVal,
    omzet: omzetBarangVal,
    omzetBarang: omzetBarangVal,
    totalOngkir: totalOngkirVal,
    totalPenerimaan,
    delivery: ringkasanDelivery(sales),
    totalHpp: totalHppValue,
    totalDiskon: totalDiskonValue,
    biayaOperasional: pengeluaranOperasional.reduce((sum, c) => sum + c.nominal, 0),
    pengeluaranOperasional,
    perMetode,
    labaKotor: labaKotorValue,
    labaBersih: labaBersihValue,
    rincianProduk: rincianProdukTerjual(sales),
    rekapHarian: rekapHarian(sales, cashflows),
    rincianTransaksi: rincianTransaksi(sales)
  };
}

// Laporan produk terlaris (rentang)
export async function laporanProdukTerlaris(dariTanggal, sampaiTanggal, limit = 10) {
  const db = await openDB();
  const sales = await querySales(db, dariTanggal, sampaiTanggal);
  return produkTerlaris(sales, limit);
}

// Laporan stok menipis (sudah ada di stockService, tapi untuk konsistensi)
export async function laporanStokMenurun() {
  const { produkMenurun } = await import('../services/stockService.js');
  return produkMenurun();
}

// Riwayat shift (limit)
export async function laporanShift(limit = 20) {
  const { listShifts } = await import('../services/shiftService.js');
  return listShifts({ limit });
}

// Helper: query sales rentang (exclude void)
async function querySales(db, dari, sampai) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sales', 'readonly');
    const idx = tx.objectStore('sales').index('tanggal');
    const range = IDBKeyRange.bound(dari, sampai);
    const req = idx.getAll(range);
    req.onsuccess = () => resolve(req.result.filter(s => !s.void));
    req.onerror = () => reject(req.error);
  });
}

// Helper: query cashflow rentang
async function queryCashflow(db, dari, sampai) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cashflow', 'readonly');
    const idx = tx.objectStore('cashflow').index('tanggal');
    const range = IDBKeyRange.bound(dari, sampai);
    const req = idx.getAll(range);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Export database (semua data) — untuk backup
export async function exportDatabase() {
  const db = await openDB();
  const stores = ['products', 'purchases', 'sales', 'shifts', 'cashflow', 'stockMoves', 'customers', 'deliveryOrders', 'meta'];

  const data = {};
  for (const storeName of stores) {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    const rows = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // Jangan ikutkan FileSystemDirectoryHandle (non-serializable) ke JSON backup
    data[storeName] = storeName === 'meta'
      ? rows.filter(r => r && r.key !== 'backupDirHandle')
      : rows;
  }

  return {
    version: 2,
    exported: Date.now(),
    data
  };
}

// Import database (restore backup) — WARNING: overwrite semua data
const ALLOWED_STORES = ['products', 'purchases', 'sales', 'shifts', 'cashflow', 'stockMoves', 'customers', 'deliveryOrders', 'meta'];

export async function importDatabase(backup) {
  if (!backup || (backup.version !== 1 && backup.version !== 2)) {
    throw new Error('Versi backup tidak didukung');
  }
  if (!backup.data || typeof backup.data !== 'object') throw new Error('Format data backup tidak valid');

  const db = await openDB();
  const stores = Object.keys(backup.data).filter(name => ALLOWED_STORES.includes(name));
  if (stores.length === 0) throw new Error('Backup tidak berisi store POS yang valid');

  for (const storeName of stores) {
    if (!Array.isArray(backup.data[storeName])) {
      throw new Error(`Format store "${storeName}" tidak valid`);
    }
  }

  // Pertahankan handle folder backup lokal di PC agar tidak hilang saat restore
  const existingFolderHandle = (await getByKey('meta', 'backupDirHandle'))?.value || null;
  const targetStores = stores.filter(name => db.objectStoreNames.contains(name));
  if (targetStores.length === 0) throw new Error('Tidak ada store tujuan yang tersedia di database');

  // Restore atomik dalam 1 transaksi IDB lintas semua store agar error di tengah otomatis rollback
  const txStores = db.objectStoreNames.contains('meta') && !targetStores.includes('meta')
    ? [...targetStores, 'meta']
    : targetStores;

  await new Promise((resolve, reject) => {
    const tx = db.transaction(txStores, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Restore backup gagal'));
    tx.onabort = () => reject(tx.error || new Error('Restore backup dibatalkan'));

    try {
      for (const storeName of targetStores) {
        const store = tx.objectStore(storeName);
        store.clear();
        for (const record of backup.data[storeName]) {
          if (storeName === 'meta' && record?.key === 'backupDirHandle') continue;
          store.put(record);
        }
      }

      if (db.objectStoreNames.contains('meta')) {
        const metaStore = tx.objectStore('meta');
        if (existingFolderHandle && typeof existingFolderHandle.getFileHandle === 'function') {
          metaStore.put({ key: 'backupDirHandle', value: existingFolderHandle });
        }
        metaStore.put({ key: 'backupTerakhir', value: Date.now() });
      }
    } catch (err) {
      tx.abort();
      reject(err);
    }
  });

  invalidateCustomerCache();
}
