// Validasi checkout — logika murni, tanpa DOM/IndexedDB.
// Dipakai UI kasir sebelum simpanPenjualan; dites tanpa mock.

// items: array keranjang (subtotal), pembayaran: array {metode, jumlah}, totalNetto: integer rupiah
export function validateCheckout(items, pembayaran, totalNetto) {
  if (!items || items.length === 0) return { ok: false, reason: 'keranjang-kosong' };
  if (!pembayaran || pembayaran.length === 0) return { ok: false, reason: 'belum-bayar' };
  const dibayar = pembayaran.reduce((s, p) => s + p.jumlah, 0);
  if (dibayar < totalNetto) {
    return { ok: false, reason: 'kurang-bayar', kurang: totalNetto - dibayar };
  }
  return { ok: true };
}

// Kembalian hanya dari kelebihan uang TUNAI.
// QRIS/transfer/kartu selalu dibayar pas; kelebihan non-tunai bukan kembalian.
export function hitungKembalianTunai(pembayaran, totalNetto) {
  const dibayar = pembayaran.reduce((s, p) => s + p.jumlah, 0);
  const kelebihan = dibayar - totalNetto;
  if (kelebihan <= 0) return 0;
  const totalTunai = pembayaran
    .filter(p => p.metode === 'tunai')
    .reduce((s, p) => s + p.jumlah, 0);
  return Math.min(kelebihan, totalTunai);
}

/**
 * Hitung nomor urut dokumen berikutnya dari counter meta.
 * Jika resetBulanan = true, nomor urut kembali ke 1 saat periode YYMM berganti.
 */
export function nextCounterSeq(counter, periode, resetBulanan = true) {
  const prevPeriode = counter?.periode || '';
  const prevNext = Number.isSafeInteger(counter?.next) && counter.next >= 1 ? counter.next : 1;
  const seq = resetBulanan && prevPeriode !== periode ? 1 : prevNext;
  return { periode, seq, next: seq + 1 };
}

/**
 * Gabungkan pembayaran yang sudah dikunci dengan nominal tunai pending di input
 * apabila masih ada sisa tagihan (mendukung 1-step Uang Pas & split QRIS tanpa bentrok).
 */
export function resolveCheckoutPayments(pembayaranList, pendingCashAmount, totalNetto) {
  const list = Array.isArray(pembayaranList) ? [...pembayaranList] : [];
  const dibayar = list.reduce((s, p) => s + (Number(p?.jumlah) || 0), 0);
  const sisa = Math.max(0, (Number(totalNetto) || 0) - dibayar);
  if (sisa > 0 && Number.isSafeInteger(pendingCashAmount) && pendingCashAmount > 0) {
    list.push({ metode: 'tunai', jumlah: pendingCashAmount });
  }
  return list;
}
