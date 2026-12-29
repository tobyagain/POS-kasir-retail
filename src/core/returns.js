// core/returns.js — kalkulasi retur penjualan lintas shift/sebagian. FUNGSI MURNI (tanpa I/O).
// Distribusi diskonNota proporsional diselaraskan dengan core/reports.js.

const KONDISI_VALID = new Set(['layak', 'rusak']);

/**
 * Bangun peta item terjual per produkId beserta alokasi diskonNota proporsional.
 * Menjamin jumlah netLineTotal seluruh item === totalBruto - diskonNota.
 */
function buildAllocatedSaleItemMap(sale) {
  const saleItems = Array.isArray(sale?.items) ? sale.items : [];
  const subOf = (it) => Number(
    it.subtotal ?? ((Number(it.qty || 0) * Number(it.hargaJualSnapshot || 0)) - Number(it.diskonItem || 0))
  );
  const totalBruto = saleItems.reduce((sum, it) => sum + subOf(it), 0);
  const diskonNota = Math.max(0, Number(sale?.diskonNota || 0));

  let diskonTeralokasi = 0;
  const byProduk = new Map();

  saleItems.forEach((it, index) => {
    const qty = Number(it.qty || 0);
    const hargaJualSnapshot = Number(it.hargaJualSnapshot || 0);
    const hppSnapshot = Number(it.hppSnapshot || 0);
    const subtotal = subOf(it);
    const alokDiskonNota = index === saleItems.length - 1
      ? diskonNota - diskonTeralokasi
      : (totalBruto > 0 ? Math.floor(diskonNota * (subtotal / totalBruto)) : 0);
    diskonTeralokasi += alokDiskonNota;

    const netLineTotal = Math.max(0, subtotal - alokDiskonNota);
    const key = it.produkId;
    if (!key) return;

    const existing = byProduk.get(key);
    if (existing) {
      existing.soldQty += qty;
      existing.netLineTotal += netLineTotal;
      existing.totalHargaJualLine += hargaJualSnapshot * qty;
      existing.totalHppLine += hppSnapshot * qty;
      existing.hargaJualSnapshot = existing.soldQty > 0
        ? Math.round(existing.totalHargaJualLine / existing.soldQty)
        : hargaJualSnapshot;
      existing.hppSnapshot = existing.soldQty > 0
        ? Math.round(existing.totalHppLine / existing.soldQty)
        : hppSnapshot;
    } else {
      byProduk.set(key, {
        produkId: key,
        nama: String(it.nama || ''),
        soldQty: qty,
        hargaJualSnapshot,
        totalHargaJualLine: hargaJualSnapshot * qty,
        hppSnapshot,
        totalHppLine: hppSnapshot * qty,
        netLineTotal
      });
    }
  });

  return byProduk;
}

/**
 * Hitung qty & nilai refund yang sudah diretur sebelumnya per produkId dari existingReturns.
 */
function buildExistingReturnTotals(existingReturns = []) {
  const qtyByProduk = new Map();
  const refundByProduk = new Map();

  for (const ret of (Array.isArray(existingReturns) ? existingReturns : [])) {
    if (!ret || ret.batal) continue;
    for (const it of (Array.isArray(ret.items) ? ret.items : [])) {
      if (!it?.produkId) continue;
      qtyByProduk.set(it.produkId, (qtyByProduk.get(it.produkId) || 0) + Number(it.qty || 0));
      refundByProduk.set(it.produkId, (refundByProduk.get(it.produkId) || 0) + Number(it.subtotalRefund || 0));
    }
  }

  return { qtyByProduk, refundByProduk };
}

/**
 * Helper murni untuk UI: daftar item transaksi beserta qty beli, sudah retur, sisa bisa diretur, dan estimasi refund per unit.
 */
export function hitungSisaBisaDiretur(sale, existingReturns = []) {
  if (!sale || typeof sale !== 'object' || sale.void) return [];
  const byProduk = buildAllocatedSaleItemMap(sale);
  const { qtyByProduk, refundByProduk } = buildExistingReturnTotals(existingReturns);

  const out = [];
  for (const info of byProduk.values()) {
    const sudahRetur = qtyByProduk.get(info.produkId) || 0;
    const sisaBisaRetur = Math.max(0, info.soldQty - sudahRetur);
    const sudahRefund = refundByProduk.get(info.produkId) || 0;
    const sisaNilaiRefund = Math.max(0, info.netLineTotal - sudahRefund);
    const refundPerUnit = info.soldQty > 0 ? Math.round(info.netLineTotal / info.soldQty) : 0;

    out.push({
      produkId: info.produkId,
      nama: info.nama,
      qtyBeli: info.soldQty,
      sudahRetur,
      sisaBisaRetur,
      hargaJualSnapshot: info.hargaJualSnapshot,
      hppSnapshot: info.hppSnapshot,
      netLineTotal: info.netLineTotal,
      sisaNilaiRefund,
      refundPerUnit
    });
  }
  return out;
}

/**
 * Hitung ringkasan retur penjualan (penuh/sebagian, lintas shift).
 *
 * @param {object} p
 * @param {object} p.sale
 * @param {Array<{ produkId: string, qty: number, kondisi?: 'layak'|'rusak' }>} p.returnItems
 * @param {Array<object>} [p.existingReturns=[]]
 * @returns {{ saleId: string|null, noStruk: string, items: Array<object>, totalQty: number, totalRefund: number, totalHppReturLayak: number, totalHppReturRusak: number }}
 */
export function hitungRingkasanRetur({ sale, returnItems, existingReturns = [] } = {}) {
  if (!sale || typeof sale !== 'object') {
    throw new Error('Transaksi penjualan tidak ditemukan');
  }
  if (sale.void) {
    throw new Error('Transaksi yang sudah void tidak dapat diretur');
  }
  if (!Array.isArray(returnItems) || returnItems.length === 0) {
    throw new Error('Minimal 1 item retur wajib dipilih');
  }

  const byProduk = buildAllocatedSaleItemMap(sale);
  const { qtyByProduk, refundByProduk } = buildExistingReturnTotals(existingReturns);

  // Salin counter berjalan untuk menangani beberapa baris produkId yang sama (mis. 1 layak + 1 rusak)
  const runningQty = new Map(qtyByProduk);
  const runningRefund = new Map(refundByProduk);

  const detailItems = [];
  let totalQty = 0;
  let totalRefund = 0;
  let totalHppReturLayak = 0;
  let totalHppReturRusak = 0;

  for (const raw of returnItems) {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Item retur tidak valid');
    }
    const qty = Number(raw.qty);
    if (!Number.isSafeInteger(qty) || qty < 0) {
      throw new Error('Qty retur harus bilangan bulat >= 0');
    }
    if (qty === 0) continue;

    const kondisi = raw.kondisi === undefined || raw.kondisi === null ? 'layak' : String(raw.kondisi).trim();
    if (!KONDISI_VALID.has(kondisi)) {
      throw new Error(`Kondisi retur tidak valid: "${kondisi}". Pilih 'layak' atau 'rusak'.`);
    }

    const saleItem = byProduk.get(raw.produkId);
    if (!saleItem) {
      throw new Error(`Produk tidak ditemukan dalam transaksi asal: ${raw.produkId}`);
    }

    const prevQty = runningQty.get(raw.produkId) || 0;
    const maxQtyReturnable = Math.max(0, saleItem.soldQty - prevQty);
    if (qty > maxQtyReturnable) {
      throw new Error(
        `Qty retur (${qty}) melebihi sisa yang dapat diretur (${maxQtyReturnable}) untuk ${saleItem.nama}`
      );
    }

    const prevRefund = runningRefund.get(raw.produkId) || 0;
    const sisaNilai = Math.max(0, saleItem.netLineTotal - prevRefund);
    const isFinalUnit = (prevQty + qty) === saleItem.soldQty;
    const subtotalRefund = isFinalUnit
      ? sisaNilai
      : Math.min(sisaNilai, Math.round((saleItem.netLineTotal * qty) / saleItem.soldQty));
    const refundPerUnit = Math.round(subtotalRefund / qty);
    const hppTotal = saleItem.hppSnapshot * qty;

    runningQty.set(raw.produkId, prevQty + qty);
    runningRefund.set(raw.produkId, prevRefund + subtotalRefund);

    totalQty += qty;
    totalRefund += subtotalRefund;
    if (kondisi === 'layak') {
      totalHppReturLayak += hppTotal;
    } else {
      totalHppReturRusak += hppTotal;
    }

    detailItems.push({
      produkId: saleItem.produkId,
      nama: saleItem.nama,
      qty,
      kondisi,
      hargaJualSnapshot: saleItem.hargaJualSnapshot,
      hppSnapshot: saleItem.hppSnapshot,
      refundPerUnit,
      subtotalRefund,
      hppTotal
    });
  }

  if (detailItems.length === 0) {
    throw new Error('Minimal 1 item dengan qty retur > 0 wajib dipilih');
  }

  return {
    saleId: sale.id || null,
    noStruk: sale.noStruk || '',
    items: detailItems,
    totalQty,
    totalRefund,
    totalHppReturLayak,
    totalHppReturRusak
  };
}
