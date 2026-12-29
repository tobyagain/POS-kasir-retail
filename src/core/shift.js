// core/shift.js — hitung kas sistem & selisih shift. FUNGSI MURNI.
// Lihat CLAUDE.md INV-4. Hanya penjualan TUNAI yang menyentuh laci.
import { alokasiPembayaranNetto } from './reports.js';

/**
 * Total bagian TUNAI dari semua penjualan (mengabaikan yang void).
 * QRIS/transfer/kartu diabaikan — tidak masuk laci.
 * PENTING: hitung tunaiDibayar - kembalian (yang masuk laci netto).
 * @param {Array} sales  array sale (punya .void, .pembayaran[], .kembalian)
 * @returns {number}
 */
export function totalTunaiPenjualan(sales) {
  let total = 0;
  for (const s of sales) {
    const tunaiDibayar = (s.pembayaran || []).filter(p => p.metode === 'tunai').reduce((sum, p) => sum + p.jumlah, 0);
    const kembalian = s.kembalian || 0;
    const tunaiNetto = Math.max(0, tunaiDibayar - kembalian);
    if (s.void) {
      if (s.refund?.status === 'pending') {
        // Refund pending: uang tunai dari transaksi sebelumnya masih ada di laci.
        total += tunaiNetto;
      } else if (s.refund?.status === 'selesai') {
        // Refund selesai: uang masuk awal (+tunaiNetto) dikurangi refund tunai -> impas 0 utk refund penuh.
        total += (tunaiNetto - Number(s.refund.tunai || 0));
      }
      // Data void lama tanpa s.refund diabaikan (0, impas).
      continue;
    }
    total += tunaiNetto;
  }
  return total;
}

/**
 * Kas keluar/masuk manual (cashflow) yang menyentuh laci tunai, dalam shift ini.
 * @param {Array} cashflow  array cashflow (punya .jenis 'masuk'|'keluar', .nominal, .tunai)
 * @returns {{masuk:number, keluar:number}}
 */
export function totalKasManual(cashflow) {
  let masuk = 0, keluar = 0;
  for (const c of cashflow) {
    if (c.tunai === false) continue; // non-tunai tidak menyentuh laci
    if (c.jenis === 'masuk') masuk += c.nominal;
    else if (c.jenis === 'keluar') keluar += c.nominal;
  }
  return { masuk, keluar };
}

/**
 * Kas yang seharusnya ada di laci menurut sistem (INV-4).
 * @param {object} shift     punya .modalAwal
 * @param {Array}  sales     penjualan shift ini
 * @param {Array}  cashflow  kas manual shift ini
 * @returns {number}
 */
export function hitungKasSistem(shift, sales, cashflow) {
  const tunai = totalTunaiPenjualan(sales);
  const { masuk, keluar } = totalKasManual(cashflow);
  return shift.modalAwal + tunai + masuk - keluar;
}

/**
 * Selisih = kas fisik (dihitung kasir) - kas sistem.
 * > 0 lebih, < 0 kurang.
 */
export function hitungSelisih(kasFisik, kasSistem) {
  return kasFisik - kasSistem;
}

/**
 * Daftar pecahan uang tunai Rupiah untuk kalkulator hitung kas fisik.
 */
export const PECAHAN_RUPIAH = [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100];

/**
 * Hitung total kas fisik dari peta jumlah lembar/koin per pecahan Rupiah.
 * @param {Object<string|number, number>} counts mis. { 100000: 2, 50000: 3 }
 * @returns {number}
 */
export function hitungTotalPecahan(counts = {}) {
  if (!counts || typeof counts !== 'object') return 0;
  let total = 0;
  for (const pecahan of PECAHAN_RUPIAH) {
    const raw = counts[pecahan] ?? counts[String(pecahan)] ?? 0;
    const qty = Number(raw);
    if (Number.isFinite(qty) && qty > 0) {
      total += pecahan * Math.floor(qty);
    }
  }
  return total;
}

/**
 * Ringkasan omzet per metode bayar (semua metode, exclude void).
 * Omzet TIDAK sama dengan kas laci — QRIS/transfer tetap omzet.
 * @param {Array} sales
 * @returns {Object<string,number>} mis. { tunai: 500000, qris: 120000 }
 */
export function ringkasanPerMetode(sales) {
  const out = {};
  for (const s of sales) {
    if (s.void) continue;
    for (const p of alokasiPembayaranNetto(s)) {
      out[p.metode] = (out[p.metode] || 0) + p.jumlah;
    }
  }
  return out;
}
