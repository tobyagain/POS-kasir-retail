// archiveService — arsip data lama, bersihkan DB untuk performa
import { getAll, transaction } from '../data/db.js';

/**
 * Kumpulkan data lama untuk diarsipkan tanpa menghapus dari DB.
 * Shift dipilih berdasarkan `status === 'closed' && tutup < cutoffDate`, lalu
 * `sales` & `cashflow` dipilih berdasarkan keanggotaan `oldShiftIds` agar 0 orphan record.
 */
async function collectArchiveData(cutoffDate) {
  const [sales, purchases, shifts, cashflow, stockMoves, deliveryOrders, returns] = await Promise.all([
    getAll('sales'),
    getAll('purchases'),
    getAll('shifts'),
    getAll('cashflow'),
    getAll('stockMoves'),
    getAll('deliveryOrders'),
    getAll('returns')
  ]);

  const oldShifts = shifts.filter(
    sh => sh.status === 'closed' && Number.isFinite(sh.tutup) && sh.tutup < cutoffDate
  );
  const oldShiftIds = new Set(oldShifts.map(sh => sh.id));
  const oldSales = sales.filter(s => oldShiftIds.has(s.shiftId));
  const oldSaleIds = new Set(oldSales.map(s => s.id));
  const oldCashflow = cashflow.filter(c => oldShiftIds.has(c.shiftId));
  const oldReturns = returns.filter(r => oldShiftIds.has(r.shiftId) || oldSaleIds.has(r.saleId));
  const oldPurchases = purchases.filter(p => p.tanggal < cutoffDate);
  const oldStockMoves = stockMoves.filter(m => m.tanggal < cutoffDate);
  // Hanya arsipkan order delivery final (lunas yang sale-nya ikut diarsip) atau batal sebelum cutoff
  const oldDeliveryOrders = deliveryOrders.filter(o => {
    if (o.batal) return o.tanggal < cutoffDate;
    if (o.statusBayar === 'lunas') {
      return o.saleId ? oldSaleIds.has(o.saleId) : o.tanggal < cutoffDate;
    }
    return false;
  });

  const archive = {
    exportDate: Date.now(),
    cutoffDate,
    sales: oldSales,
    purchases: oldPurchases,
    shifts: oldShifts,
    cashflow: oldCashflow,
    stockMoves: oldStockMoves,
    deliveryOrders: oldDeliveryOrders,
    returns: oldReturns
  };

  const deletedCounts = {
    sales: oldSales.length,
    purchases: oldPurchases.length,
    shifts: oldShifts.length,
    cashflow: oldCashflow.length,
    stockMoves: oldStockMoves.length,
    deliveryOrders: oldDeliveryOrders.length,
    returns: oldReturns.length
  };

  return { archive, deletedCounts };
}

/**
 * Arsip transaksi & data terkait lebih lama dari cutoffDate.
 * Jika `beforeDelete(archive)` diberikan, ia dieksekusi & ditunggu selesai SEBELUM
 * data dihapus dari IndexedDB (jika gagal/throw, DB tetap utuh).
 *
 * @param {number} cutoffDate - epoch ms, data sebelum ini diarsipkan
 * @param {{ beforeDelete?: (archive: object) => (void|Promise<void>) }} [options]
 * @returns {Promise<{ archived: object, deletedCounts: object }>}
 */
export async function archiveOldData(cutoffDate, { beforeDelete } = {}) {
  const { archive, deletedCounts } = await collectArchiveData(cutoffDate);

  const totalToDelete = Object.values(deletedCounts).reduce((sum, n) => sum + n, 0);
  if (totalToDelete === 0) {
    return { archived: archive, deletedCounts };
  }

  // Pastikan export/download selesai sebelum menghapus record dari DB
  if (typeof beforeDelete === 'function') {
    await beforeDelete(archive);
  }

  await transaction(
    ['sales', 'purchases', 'shifts', 'cashflow', 'stockMoves', 'deliveryOrders', 'returns'],
    'readwrite',
    (stores) => {
      archive.returns.forEach(r => stores.returns.delete(r.id));
      archive.deliveryOrders.forEach(o => stores.deliveryOrders.delete(o.id));
      archive.sales.forEach(s => stores.sales.delete(s.id));
      archive.purchases.forEach(p => stores.purchases.delete(p.id));
      archive.shifts.forEach(sh => stores.shifts.delete(sh.id));
      archive.cashflow.forEach(c => stores.cashflow.delete(c.id));
      archive.stockMoves.forEach(m => stores.stockMoves.delete(m.id));
    }
  );

  return {
    archived: archive,
    deletedCounts
  };
}

function downloadArchiveFile(archive, cutoff) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Environment browser tidak mendukung download arsip');
  }
  const json = JSON.stringify(archive);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `arsip-${formatDate(cutoff)}-to-${formatDate(archive.exportDate)}.json`;
  a.style.display = 'none';
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/**
 * Arsip otomatis data >1 tahun (atau threshold setting).
 * Download file arsip JSON terlebih dahulu sebelum menghapus data dari IndexedDB.
 */
export async function autoArchiveOldData(thresholdMonths = 12) {
  const now = Date.now();
  const cutoff = now - (thresholdMonths * 30 * 24 * 60 * 60 * 1000);

  const result = await archiveOldData(cutoff, {
    beforeDelete: (archive) => downloadArchiveFile(archive, cutoff)
  });

  return result.deletedCounts;
}

/**
 * Restore arsip (import kembali ke DB).
 * Untuk audit/laporan data lama.
 */
export async function restoreArchive(archiveJson) {
  const archive = typeof archiveJson === 'string' 
    ? JSON.parse(archiveJson)
    : archiveJson;

  await transaction(
    ['sales', 'purchases', 'shifts', 'cashflow', 'stockMoves', 'deliveryOrders', 'returns'],
    'readwrite',
    (stores) => {
      archive.returns?.forEach(r => stores.returns.put(r));
      archive.deliveryOrders?.forEach(o => stores.deliveryOrders.put(o));
      archive.sales?.forEach(s => stores.sales.put(s));
      archive.purchases?.forEach(p => stores.purchases.put(p));
      archive.shifts?.forEach(sh => stores.shifts.put(sh));
      archive.cashflow?.forEach(c => stores.cashflow.put(c));
      archive.stockMoves?.forEach(m => stores.stockMoves.put(m));
    }
  );

  return {
    restored: {
      sales: archive.sales?.length || 0,
      purchases: archive.purchases?.length || 0,
      shifts: archive.shifts?.length || 0,
      cashflow: archive.cashflow?.length || 0,
      stockMoves: archive.stockMoves?.length || 0,
      deliveryOrders: archive.deliveryOrders?.length || 0,
      returns: archive.returns?.length || 0
    }
  };
}

function formatDate(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}
