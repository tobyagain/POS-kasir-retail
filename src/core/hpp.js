// core/hpp.js — HPP rata-rata bergerak. FUNGSI MURNI (tanpa I/O).
// Lihat CLAUDE.md INV-3. Uang = integer rupiah.

/**
 * Hitung HPP & stok baru setelah barang masuk (moving average).
 *
 * @param {object} p
 * @param {number} p.stokLama   stok sebelum barang masuk (boleh <= 0)
 * @param {number} p.hppLama    HPP berjalan sebelumnya (integer rupiah)
 * @param {number} p.qtyMasuk   jumlah masuk (> 0)
 * @param {number} p.hargaBeli  harga beli per unit (integer rupiah)
 * @returns {{stokBaru:number, hppBaru:number}}
 */
export function hitungHppBaru({ stokLama, hppLama, qtyMasuk, hargaBeli }) {
  if (!Number.isFinite(stokLama)) {
    throw new Error('stokLama tidak valid');
  }
  if (!Number.isFinite(hppLama) || hppLama < 0) {
    throw new Error('hppLama tidak valid');
  }
  if (!Number.isFinite(qtyMasuk) || qtyMasuk <= 0) {
    throw new Error('qtyMasuk harus > 0');
  }
  if (!Number.isFinite(hargaBeli) || hargaBeli < 0) {
    throw new Error('hargaBeli tidak valid');
  }

  const stokBaru = stokLama + qtyMasuk;

  // INV-3 kasus tepi: stok lama <= 0 -> HPP mengikuti harga beli terbaru.
  // (Rata-rata bergerak tidak bermakna kalau tak ada / minus stok sebagai basis.)
  if (stokLama <= 0) {
    return { stokBaru, hppBaru: hargaBeli };
  }

  const totalNilai = stokLama * hppLama + qtyMasuk * hargaBeli;
  const hppBaru = Math.round(totalNilai / stokBaru);
  return { stokBaru, hppBaru };
}

/**
 * Hitung stok & HPP baru saat mengoreksi atau meretur item pada nota barang masuk.
 * Membalik pengaruh nilai lama (qtyLama * hargaBeliLama) lalu menerapkan nilai baru.
 *
 * @param {object} p
 * @param {number} p.stokSaatIni    stok produk saat ini di master
 * @param {number} p.hppSaatIni     HPP berjalan saat ini (integer rupiah)
 * @param {number} p.qtyLama        qty item pada nota sebelum koreksi
 * @param {number} p.hargaBeliLama  harga beli per unit sebelum koreksi
 * @param {number} p.qtyBaru        qty item sesudah koreksi (>= 0; 0 = retur penuh)
 * @param {number} p.hargaBeliBaru  harga beli per unit sesudah koreksi (>= 0)
 * @returns {{ stokBaru: number, hppBaru: number, deltaQty: number, selisihNilai: number }}
 */
export function hitungKoreksiPembelian({
  stokSaatIni,
  hppSaatIni,
  qtyLama,
  hargaBeliLama,
  qtyBaru,
  hargaBeliBaru
}) {
  if (!Number.isFinite(stokSaatIni)) throw new Error('stokSaatIni tidak valid');
  if (!Number.isFinite(hppSaatIni) || hppSaatIni < 0) throw new Error('hppSaatIni tidak valid');
  if (!Number.isFinite(qtyLama) || qtyLama < 0) throw new Error('qtyLama tidak valid');
  if (!Number.isFinite(hargaBeliLama) || hargaBeliLama < 0) throw new Error('hargaBeliLama tidak valid');
  if (!Number.isFinite(qtyBaru) || qtyBaru < 0) throw new Error('qtyBaru tidak valid');
  if (!Number.isFinite(hargaBeliBaru) || hargaBeliBaru < 0) throw new Error('hargaBeliBaru tidak valid');

  const deltaQty = qtyBaru - qtyLama;
  const stokBaru = stokSaatIni + deltaQty;
  const nilaiLamaNota = qtyLama * hargaBeliLama;
  const nilaiBaruNota = qtyBaru * hargaBeliBaru;
  const selisihNilai = nilaiBaruNota - nilaiLamaNota;
  const nilaiBaru = (stokSaatIni * hppSaatIni) + nilaiBaruNota - nilaiLamaNota;
  const peringatanStokTerjual = stokSaatIni < qtyLama;

  let hppBaru;
  if (stokBaru <= 0 || nilaiBaru < 0) {
    // Fallback aman bila stok habis atau sebagian barang sudah terjual sehingga nilaiBaru < 0
    hppBaru = hargaBeliBaru > 0 ? Math.round(hargaBeliBaru) : Math.round(hppSaatIni);
  } else {
    hppBaru = Math.round(nilaiBaru / stokBaru);
  }

  return { stokBaru, hppBaru, deltaQty, selisihNilai, peringatanStokTerjual };
}
