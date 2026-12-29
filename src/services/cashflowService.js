// cashflowService — kas masuk/keluar non-penjualan
import { transaction, generateId } from '../data/db.js';

// Catat cashflow (atomik: verifikasi shift open + simpan dalam 1 transaksi readwrite)
export async function catatCashflow({ shiftId, jenis, kategori, nominal, keterangan, tunai = true }) {
  if (!shiftId) throw new Error('shiftId wajib');
  if (!['masuk', 'keluar'].includes(jenis)) throw new Error('jenis harus masuk/keluar');

  nominal = Number(nominal);
  if (!Number.isSafeInteger(nominal) || nominal <= 0) {
    throw new Error('nominal harus bilangan bulat rupiah > 0');
  }

  // Validasi kategori
  if (!KATEGORI[jenis].includes(kategori)) {
    throw new Error(`Kategori '${kategori}' tidak valid untuk ${jenis}. Pilih dari: ${KATEGORI[jenis].join(', ')}`);
  }

  let cashflow = null;
  await transaction(['shifts', 'cashflow'], 'readwrite', (stores, tx) => {
    const shiftReq = stores.shifts.get(shiftId);
    shiftReq.onerror = () => tx.abort();
    shiftReq.onsuccess = () => {
      const shift = shiftReq.result;
      if (!shift || shift.status !== 'open') {
        tx._abortError = new Error('Shift tidak terbuka');
        tx.abort();
        return;
      }

      cashflow = {
        id: generateId('cf'),
        shiftId,
        tanggal: Date.now(),
        jenis,
        kategori: kategori || '',
        nominal,
        keterangan: keterangan || '',
        tunai
      };

      stores.cashflow.put(cashflow);
    };
  });

  return cashflow;
}

// List cashflow (filter shift/rentang)
export async function listCashflow({ shiftId, dariTanggal, sampaiTanggal } = {}) {
  const db = await import('../data/db.js').then(m => m.openDB());
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cashflow', 'readonly');
    const store = tx.objectStore('cashflow');

    let req;
    if (shiftId) {
      req = store.index('shiftId').getAll(shiftId);
    } else if (dariTanggal && sampaiTanggal) {
      const range = IDBKeyRange.bound(dariTanggal, sampaiTanggal);
      req = store.index('tanggal').getAll(range);
    } else {
      req = store.getAll();
    }

    req.onsuccess = () => resolve(req.result.sort((a, b) => b.tanggal - a.tanggal));
    req.onerror = () => reject(req.error);
  });
}

// Kategori valid (mencakup kategori sistem otomatis seperti retur_penjualan)
export const KATEGORI = {
  keluar: ['operasional', 'setor_kas', 'prive', 'retur_penjualan', 'beli_stok'],
  masuk: ['modal_tambahan', 'lain']
};

// Kategori untuk dropdown input manual di UI Kas (tanpa kategori sistem otomatis)
export const KATEGORI_MANUAL = {
  keluar: ['operasional', 'setor_kas', 'prive'],
  masuk: ['modal_tambahan', 'lain']
};

// Label ramah pengguna untuk tampilan UI & tabel riwayat cashflow
export const KATEGORI_LABEL = {
  operasional: 'Biaya Operasional',
  setor_kas: 'Setor Kas / Bank (Cash Drop)',
  prive: 'Prive / Ambil Pribadi',
  retur_penjualan: 'Retur Penjualan (Otomatis)',
  beli_stok: 'Pembelian Stok',
  modal_tambahan: 'Modal Tambahan',
  lain: 'Kas Masuk Lainnya'
};
