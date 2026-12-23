// reportService — orkestrasi laporan (ambil data, panggil core)
import { openDB } from '../data/db.js';
import {
  labaKotor,
  labaBersih,
  produkTerlaris,
  omzetPerMetode,
  omzetBarang,
  totalOngkir,
  ringkasanDelivery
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

  // Omzet per metode, dialokasi ke total netto agar kembalian tidak ikut omzet.
  const perMetode = omzetPerMetode(sales);

  const omzetBarangVal = omzetBarang(sales);
  const totalOngkirVal = totalOngkir(sales);
  const totalPenerimaan = omzetBarangVal + totalOngkirVal;

  return {
    periode: { dari: dariTanggal, sampai: sampaiTanggal },
    totalTransaksi: sales.length,
    totalOmzet: omzetBarangVal,
    omzet: omzetBarangVal,
    omzetBarang: omzetBarangVal,
    totalOngkir: totalOngkirVal,
    totalPenerimaan,
    delivery: ringkasanDelivery(sales),
    biayaOperasional: cashflows
      .filter(c => c.jenis === 'keluar' && c.kategori === 'operasional')
      .reduce((sum, c) => sum + c.nominal, 0),
    perMetode,
    labaKotor: labaKotorValue,
    labaBersih: labaBersihValue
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
    data[storeName] = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  return {
    version: 2,
    exported: Date.now(),
    data
  };
}

// Import database (restore backup) — WARNING: overwrite semua data
export async function importDatabase(backup) {
  if (!backup || (backup.version !== 1 && backup.version !== 2)) {
    throw new Error('Versi backup tidak didukung');
  }

  const db = await openDB();
  const stores = Object.keys(backup.data || {});

  for (const storeName of stores) {
    if (!db.objectStoreNames.contains(storeName)) continue;
    const records = Array.isArray(backup.data[storeName]) ? backup.data[storeName] : [];
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);

    // Clear store
    await new Promise((resolve, reject) => {
      const req = store.clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });

    // Insert data
    for (const record of records) {
      await new Promise((resolve, reject) => {
        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    }
  }

  // Update backupTerakhir
  const { put } = await import('../data/db.js');
  await put('meta', { key: 'backupTerakhir', value: Date.now() });
}
