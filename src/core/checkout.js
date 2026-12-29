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

/**
 * Hitung nominal diskon nota (integer rupiah) dari mode 'rp' atau 'pct'.
 * - mode 'rp': bulatkan integer & clamp 0..subtotal
 * - mode 'pct': clamp persen 0..100, bulatkan Math.round(subtotal * pct / 100), clamp 0..subtotal
 */
export function hitungDiskonNota({ subtotal = 0, mode = 'rp', value = 0 } = {}) {
  const safeSubtotal = Math.max(0, Math.round(Number(subtotal) || 0));
  const rawValue = Number(value);
  if (safeSubtotal <= 0 || !Number.isFinite(rawValue) || rawValue <= 0) {
    return 0;
  }
  if (mode === 'pct') {
    const pct = Math.min(100, Math.max(0, rawValue));
    return Math.min(safeSubtotal, Math.max(0, Math.round((safeSubtotal * pct) / 100)));
  }
  return Math.min(safeSubtotal, Math.max(0, Math.round(rawValue)));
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

/**
 * Hitung hingga 3 saran pecahan uang tunai pintar di atas total tagihan.
 * Mengembalikan [] jika total <= 0 atau tidak valid.
 */
export function hitungSaranUangTunai(total) {
  const t = Number(total);
  if (!Number.isFinite(t) || t <= 0) return [];
  const base = Math.ceil(t);
  const candidates = new Set();
  const steps = base < 10000
    ? [1000, 5000, 10000, 20000, 50000, 100000]
    : [5000, 10000, 20000, 50000, 100000];
  for (const step of steps) {
    const val = Math.ceil(base / step) * step;
    if (val > base) candidates.add(val);
  }
  const standard = [5000, 10000, 20000, 50000, 100000, 200000, 500000];
  for (const val of standard) {
    if (val > base) candidates.add(val);
  }
  if (candidates.size === 0) {
    candidates.add((Math.floor(base / 100000) + 1) * 100000);
  }
  return Array.from(candidates).sort((a, b) => a - b).slice(0, 3);
}
