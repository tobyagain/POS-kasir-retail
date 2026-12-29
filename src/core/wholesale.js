// wholesale.js — utilitas harga grosir bertingkat (fungsi murni, uang integer rupiah)

/**
 * Normalisasi daftar tier harga grosir menjadi array terurut ascending berdasarkan `minQty`.
 * - Hanya menyimpan tier dengan `minQty` safe integer >= 2 dan `harga` safe integer >= 0.
 * - Jika ada `minQty` duplikat, entri terakhir yang menang.
 * - Mengembalikan `[]` untuk input kosong/tidak valid.
 */
export function normalizeWholesaleTiers(rawTiers) {
  if (!Array.isArray(rawTiers) || rawTiers.length === 0) return [];

  const byMinQty = new Map();
  for (const entry of rawTiers) {
    if (!entry || typeof entry !== 'object') continue;
    const minQty = Number(entry.minQty);
    const harga = Number(entry.harga);
    if (!Number.isSafeInteger(minQty) || minQty < 2) continue;
    if (!Number.isSafeInteger(harga) || harga < 0) continue;
    byMinQty.set(minQty, harga);
  }

  return Array.from(byMinQty.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([minQty, harga]) => ({ minQty, harga }));
}

/**
 * Tentukan harga satuan produk untuk jumlah `qty` tertentu.
 * Memilih tier grosir tertinggi dengan `minQty <= qty` dan `harga >= 0`.
 * Mengembalikan `{ harga, isGrosir, tierMinQty, hargaNormal }`.
 */
export function resolveHargaProduk(produk, qty) {
  const hargaNormal = Math.max(0, Math.round(Number(produk?.hargaJual) || 0));
  const numericQty = Number(qty) || 0;
  const tiers = normalizeWholesaleTiers(produk?.hargaGrosir);

  let matched = null;
  for (const tier of tiers) {
    if (tier.minQty <= numericQty && tier.harga >= 0) {
      matched = tier;
    } else {
      break;
    }
  }

  if (matched && matched.harga !== hargaNormal) {
    return {
      harga: matched.harga,
      isGrosir: true,
      tierMinQty: matched.minQty,
      hargaNormal
    };
  }

  return {
    harga: hargaNormal,
    isGrosir: false,
    tierMinQty: null,
    hargaNormal
  };
}

/**
 * Format ringkas tier grosir, misalnya: ">=10: Rp 7.800, >=25: Rp 7.500".
 */
export function formatWholesaleSummary(tiers) {
  const normalized = normalizeWholesaleTiers(tiers);
  if (normalized.length === 0) return '';
  return normalized
    .map(t => `>=${t.minQty}: Rp ${t.harga.toLocaleString('id-ID')}`)
    .join(', ');
}

/**
 * Cari tier grosir terdekat berikutnya di atas `currentQty`.
 * Mengembalikan `{ minQty, harga, needQty }` atau `null` jika tidak ada.
 */
export function getNextWholesaleTier(tiers, currentQty) {
  const qty = Number(currentQty);
  if (!Number.isFinite(qty) || qty <= 0) return null;
  const normalized = normalizeWholesaleTiers(tiers);
  for (const tier of normalized) {
    if (tier.minQty > qty) {
      return {
        minQty: tier.minQty,
        harga: tier.harga,
        needQty: tier.minQty - qty
      };
    }
  }
  return null;
}
