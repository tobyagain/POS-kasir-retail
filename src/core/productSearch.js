// productSearch.js — pencarian multi-token, ekstraksi kategori, & pengurutan produk (fungsi murni)

const MS_PER_DAY = 86400000;
const ID_COLLATOR = new Intl.Collator('id', { sensitivity: 'base', numeric: true });

/**
 * Ekstrak daftar kategori unik non-kosong terurut alfabetis Bahasa Indonesia.
 */
export function extractCategories(products = []) {
  if (!Array.isArray(products)) return [];
  const seen = new Map();
  for (const p of products) {
    if (!p || p.aktif === false) continue;
    const raw = String(p.kategori ?? '').trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (!seen.has(key)) seen.set(key, raw);
  }
  return Array.from(seen.values()).sort((a, b) => ID_COLLATOR.compare(a, b));
}

/**
 * Cek apakah semua token query (dipisah spasi) cocok dengan nama, barcode, atau kategori produk.
 */
export function matchProductTokens(produk, query) {
  const trimmed = String(query ?? '').trim().toLowerCase();
  if (!trimmed) return true;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const haystack = `${produk?.nama || ''} ${produk?.barcode || ''} ${produk?.kategori || ''}`.toLowerCase();
  return tokens.every(token => haystack.includes(token));
}

/**
 * Hitung total qty terjual per `produkId` dari transaksi non-void dalam `limitDays` hari terakhir.
 */
export function computeTopProductCounts(sales = [], limitDays = 30, now = Date.now()) {
  const counts = new Map();
  if (!Array.isArray(sales)) return counts;

  const cutoff = now - Number(limitDays || 0) * MS_PER_DAY;
  for (const sale of sales) {
    if (!sale || sale.void) continue;
    const tanggal = Number(sale.tanggal);
    if (!Number.isFinite(tanggal) || tanggal < cutoff) continue;

    const items = Array.isArray(sale.items) ? sale.items : [];
    for (const item of items) {
      if (!item?.produkId) continue;
      const qty = Number(item.qty) || 0;
      if (qty <= 0) continue;
      counts.set(item.produkId, (counts.get(item.produkId) || 0) + qty);
    }
  }

  return counts;
}

/**
 * Filter dan urutkan daftar produk untuk katalog kasir.
 * Prioritas ranking saat query tidak kosong:
 * 1. Exact match barcode
 * 2. Awalan nama produk (`startsWith`)
 * 3. Jika `sortMode === 'terlaris'`, jumlah terjual dari `salesCountMap` descending
 * 4. Alfabetis Bahasa Indonesia (cached `ID_COLLATOR`)
 */
export function filterAndSortProducts(
  produkList = [],
  { query = '', kategori = '', hideZeroStock = false, sortMode = 'az', salesCountMap = null } = {}
) {
  if (!Array.isArray(produkList)) return [];

  const fullQuery = String(query ?? '').trim().toLowerCase();
  const catFilter = String(kategori ?? '').trim().toLowerCase();
  const useCategoryFilter = Boolean(catFilter) && catFilter !== 'semua';

  const filtered = produkList.filter(p => {
    if (!p || p.aktif === false) return false;
    if (hideZeroStock && !(Number(p.stok) > 0)) return false;
    if (useCategoryFilter && String(p.kategori ?? '').trim().toLowerCase() !== catFilter) {
      return false;
    }
    return matchProductTokens(p, fullQuery);
  });

  filtered.sort((a, b) => {
    if (fullQuery) {
      const aBarcodeExact = String(a.barcode || '').trim().toLowerCase() === fullQuery ? 1 : 0;
      const bBarcodeExact = String(b.barcode || '').trim().toLowerCase() === fullQuery ? 1 : 0;
      if (aBarcodeExact !== bBarcodeExact) return bBarcodeExact - aBarcodeExact;

      const aStartsWith = String(a.nama || '').toLowerCase().startsWith(fullQuery) ? 1 : 0;
      const bStartsWith = String(b.nama || '').toLowerCase().startsWith(fullQuery) ? 1 : 0;
      if (aStartsWith !== bStartsWith) return bStartsWith - aStartsWith;
    }

    if (sortMode === 'terlaris') {
      const aCount = salesCountMap?.get(a.id) || 0;
      const bCount = salesCountMap?.get(b.id) || 0;
      if (aCount !== bCount) return bCount - aCount;
    }

    return ID_COLLATOR.compare(String(a.nama || ''), String(b.nama || ''));
  });

  return filtered;
}
