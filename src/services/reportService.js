// reportService — orkestrasi laporan (ambil data, panggil core)
import { openDB, getAll, getByKey, put } from '../data/db.js';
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
  totalReturPenjualan,
  totalHppReturLayak,
  hitungNilaiAsetStok,
  rincianProdukTerjual,
  rekapHarian,
  rincianTransaksi
} from '../core/reports.js';

// Laporan omzet & profit (rentang tanggal), memperhitungkan retur penjualan
export async function laporanOmzetProfit(dariTanggal, sampaiTanggal) {
  const db = await openDB();

  // Ambil sales, cashflow, & returns dalam rentang tanggal
  const [sales, cashflows, returns] = await Promise.all([
    querySales(db, dariTanggal, sampaiTanggal),
    queryCashflow(db, dariTanggal, sampaiTanggal),
    queryReturns(db, dariTanggal, sampaiTanggal)
  ]);

  const omzetBrutoBarang = omzetBarang(sales);
  const totalReturVal = totalReturPenjualan(returns);
  const jumlahRetur = returns.length;
  const totalHppReturLayakVal = totalHppReturLayak(returns);

  const omzetBarangVal = omzetBrutoBarang - totalReturVal;
  // Tanpa clamp 0 agar identitas akuntansi labaKotor === omzetBarang - totalHpp selalu eksak
  const totalHppValue = totalHpp(sales) - totalHppReturLayakVal;
  const labaKotorValue = labaKotor(sales, returns);
  const labaBersihValue = labaBersih(sales, cashflows, returns);
  const totalDiskonValue = totalDiskonPenjualan(sales);

  // Penerimaan per metode, dialokasi ke total netto agar kembalian tidak ikut omzet.
  const perMetode = omzetPerMetode(sales);

  const totalOngkirVal = totalOngkir(sales);
  const totalPenerimaan = omzetBarangVal + totalOngkirVal;
  const salesQty = sales.reduce((sum, s) =>
    sum + (Array.isArray(s.items) ? s.items : []).reduce((q, it) => q + Number(it.qty || 0), 0), 0);
  const qtyReturLayak = returns.reduce((sum, r) =>
    sum + (Array.isArray(r.items) ? r.items : []).reduce((q, it) => q + (it?.kondisi === 'layak' ? Math.max(0, Number(it.qty || 0)) : 0), 0), 0);
  const totalQty = salesQty - qtyReturLayak;
  const pengeluaranOperasional = cashflows
    .filter(c => c.jenis === 'keluar' && c.kategori === 'operasional')
    .sort((a, b) => (b.tanggal || 0) - (a.tanggal || 0));

  return {
    periode: { dari: dariTanggal, sampai: sampaiTanggal },
    totalTransaksi: sales.length,
    totalQty,
    omzetBrutoBarang,
    totalRetur: totalReturVal,
    jumlahRetur,
    totalHppReturLayak: totalHppReturLayakVal,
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
    rincianProduk: rincianProdukTerjual(sales, returns),
    rekapHarian: rekapHarian(sales, cashflows, returns),
    rincianTransaksi: rincianTransaksi(sales)
  };
}

// Nilai aset persediaan produk aktif (SUM(max(0, stok) * HPP))
export async function laporanNilaiAsetStok() {
  const products = await getAll('products');
  return hitungNilaiAsetStok(products);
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

// Helper: query returns rentang (exclude batal)
async function queryReturns(db, dari, sampai) {
  if (!db.objectStoreNames.contains('returns')) return [];
  return new Promise((resolve, reject) => {
    const tx = db.transaction('returns', 'readonly');
    const idx = tx.objectStore('returns').index('tanggal');
    const range = IDBKeyRange.bound(dari, sampai);
    const req = idx.getAll(range);
    req.onsuccess = () => resolve((Array.isArray(req.result) ? req.result : []).filter(r => !r.batal));
    req.onerror = () => reject(req.error);
  });
}

const ALLOWED_STORES = [
  'products',
  'purchases',
  'sales',
  'shifts',
  'cashflow',
  'stockMoves',
  'customers',
  'deliveryOrders',
  'heldOrders',
  'returns',
  'meta'
];

const DEFAULT_META_SEEDS = [
  { key: 'counterStruk', value: { periode: '', next: 1 } },
  { key: 'counterNota', value: { periode: '', next: 1 } },
  { key: 'counterDelivery', value: { periode: '', next: 1 } },
  { key: 'counterRetur', value: { prefix: 'RET', resetBulanan: true, terakhir: 0, bulanTerakhir: null } },
  { key: 'counterReturBeli', value: { prefix: 'RB', resetBulanan: true, terakhir: 0, bulanTerakhir: null } },
  { key: 'toko', value: { nama: 'Toko Saya', alamat: '', telp: '' } },
  { key: 'printerEnabled', value: false },
  { key: 'printerWidth', value: '58' },
  { key: 'drawerEnabled', value: false },
  { key: 'printMethod', value: 'browser' },
  { key: 'resetStrukBulanan', value: true },
  { key: 'metodeBayarAktif', value: ['tunai', 'qris'] },
  { key: 'backupTerakhir', value: 0 }
];

// Export database (semua data) — untuk backup
export async function exportDatabase() {
  const db = await openDB();
  const stores = ALLOWED_STORES.filter(name => db.objectStoreNames.contains(name));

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
    version: 4,
    exported: Date.now(),
    data
  };
}

// Import database (restore backup) — WARNING: overwrite semua data
export async function importDatabase(backup) {
  if (!backup || ![1, 2, 3, 4].includes(backup.version)) {
    throw new Error('Versi backup tidak didukung');
  }
  if (!backup.data || typeof backup.data !== 'object') throw new Error('Format data backup tidak valid');

  const db = await openDB();
  const backupStores = Object.keys(backup.data).filter(name => ALLOWED_STORES.includes(name));
  if (backupStores.length === 0) throw new Error('Backup tidak berisi store POS yang valid');

  for (const storeName of backupStores) {
    if (!Array.isArray(backup.data[storeName])) {
      throw new Error(`Format store "${storeName}" tidak valid`);
    }
  }

  // Pertahankan handle folder backup lokal di PC agar tidak hilang saat restore
  const existingFolderHandle = db.objectStoreNames.contains('meta')
    ? (await getByKey('meta', 'backupDirHandle'))?.value || null
    : null;

  // Bersihkan seluruh ALLOWED_STORES yang ada di DB agar store v2/v3 tidak menyisakan data lama saat restore v1
  const allDbStores = ALLOWED_STORES.filter(name => db.objectStoreNames.contains(name));
  if (allDbStores.length === 0) throw new Error('Tidak ada store tujuan yang tersedia di database');

  await new Promise((resolve, reject) => {
    const tx = db.transaction(allDbStores, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx._abortError || tx.error || new Error('Restore backup gagal'));
    tx.onabort = () => reject(tx._abortError || tx.error || new Error('Restore backup dibatalkan'));

    const performRestore = () => {
      try {
        const restoredMetaKeys = new Set();
        for (const storeName of allDbStores) {
          const store = tx.objectStore(storeName);
          store.clear();
          const records = Array.isArray(backup.data[storeName]) ? backup.data[storeName] : [];
          for (const record of records) {
            if (storeName === 'meta') {
              if (!record || record.key === 'backupDirHandle') continue;
              restoredMetaKeys.add(record.key);
            }
            store.put(record);
          }
        }

        if (allDbStores.includes('meta')) {
          const metaStore = tx.objectStore('meta');
          // Re-seed default meta yang hilang (mis. counterDelivery saat restore backup v1)
          for (const seed of DEFAULT_META_SEEDS) {
            if (!restoredMetaKeys.has(seed.key)) {
              metaStore.put(seed);
            }
          }
          if (existingFolderHandle && typeof existingFolderHandle.getFileHandle === 'function') {
            metaStore.put({ key: 'backupDirHandle', value: existingFolderHandle });
          }
          metaStore.put({ key: 'backupTerakhir', value: Date.now() });
        }
      } catch (err) {
        tx._abortError = err;
        tx.abort();
      }
    };

    // Blokir restore saat masih ada shift terbuka agar tidak merusak transaksi berjalan
    if (allDbStores.includes('shifts')) {
      const openReq = tx.objectStore('shifts').index('status').getAll('open');
      openReq.onerror = () => tx.abort();
      openReq.onsuccess = () => {
        const openShifts = Array.isArray(openReq.result) ? openReq.result : [];
        if (openShifts.length > 0) {
          tx._abortError = new Error('Tidak bisa restore backup saat masih ada shift terbuka. Tutup shift terlebih dahulu.');
          tx.abort();
          return;
        }
        performRestore();
      };
    } else {
      performRestore();
    }
  });

  invalidateCustomerCache();
}
