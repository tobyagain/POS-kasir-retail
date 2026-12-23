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

// Total tagihan akhir = max(0, subtotalBarang - diskonNota) + ongkir
export function hitungTotalTagihan(subtotalBarang, diskonNota = 0, ongkir = 0) {
  return Math.max(0, subtotalBarang - diskonNota) + ongkir;
}

// Validasi data pelanggan & ongkir untuk order delivery
export function validateDeliveryInput(delivery) {
  if (!delivery || typeof delivery !== 'object') {
    return { ok: false, reason: 'delivery-kosong', message: 'Data pengiriman wajib diisi' };
  }
  const nama = typeof delivery.nama === 'string' ? delivery.nama.trim() : '';
  if (!nama) {
    return { ok: false, reason: 'nama-kosong', message: 'Nama pelanggan wajib diisi' };
  }
  const alamat = typeof delivery.alamat === 'string' ? delivery.alamat.trim() : '';
  if (!alamat) {
    return { ok: false, reason: 'alamat-kosong', message: 'Alamat pengiriman wajib diisi' };
  }
  const rawOngkir = delivery.ongkir === undefined || delivery.ongkir === null ? 0 : delivery.ongkir;
  const ongkir = Number(rawOngkir);
  if (!Number.isSafeInteger(ongkir) || ongkir < 0) {
    return { ok: false, reason: 'ongkir-invalid', message: 'Ongkir harus bilangan bulat >= 0' };
  }
  return { ok: true };
}
