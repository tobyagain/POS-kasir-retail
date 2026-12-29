// core/reports.js — agregasi laporan. FUNGSI MURNI. Baca hppSnapshot/hargaSnapshot
// dari transaksi (INV-1/2), TIDAK dari master produk. Exclude void.

export function alokasiPembayaranNetto(sale) {
  const payments = Array.isArray(sale.pembayaran) ? sale.pembayaran : [];
  const normalized = payments.map(p => ({ ...p, jumlah: Number(p.jumlah || 0) }));
  const totalDibayar = normalized.reduce((sum, p) => sum + p.jumlah, 0);
  const totalNetto = Number(sale.totalNetto ?? totalDibayar);
  if (totalDibayar <= 0 || totalNetto < 0) return [];

  let kelebihan = totalDibayar - totalNetto;
  if (kelebihan <= 0) {
    return normalized;
  }

  // Kembalian HANYA memotong komponen tunai terlebih dahulu (QRIS/transfer/kartu tetap utuh).
  const adjusted = normalized.map(p => {
    if (p.metode === 'tunai' && kelebihan > 0) {
      const potong = Math.min(p.jumlah, kelebihan);
      kelebihan -= potong;
      return { ...p, jumlah: p.jumlah - potong };
    }
    return p;
  });

  // Fallback jika data korup/legacy memiliki kelebihan non-tunai setelah seluruh tunai habis
  if (kelebihan > 0) {
    const remainingTotal = adjusted.reduce((sum, p) => sum + p.jumlah, 0);
    if (remainingTotal <= 0) return adjusted;
    let allocated = 0;
    const positiveIndices = adjusted
      .map((p, idx) => (p.jumlah > 0 ? idx : -1))
      .filter(idx => idx >= 0);
    const lastPositiveIdx = positiveIndices[positiveIndices.length - 1];
    return adjusted.map((p, idx) => {
      if (p.jumlah <= 0) return p;
      const jumlah = idx === lastPositiveIdx
        ? totalNetto - allocated
        : Math.floor(totalNetto * p.jumlah / remainingTotal);
      allocated += jumlah;
      return { ...p, jumlah };
    });
  }

  return adjusted;
}

/** Omzet per metode bayar dari daftar sale (exclude void).
 * Pembayaran dialokasi ke omzet netto agar kembalian/kelebihan tidak membesarkan omzet.
 */
export function omzetPerMetode(sales) {
  const out = {};
  for (const s of sales) {
    if (s.void) continue;
    const payments = alokasiPembayaranNetto(s);
    for (const p of payments) out[p.metode] = (out[p.metode] || 0) + p.jumlah;
  }
  return out;
}

function alokasiItemSale(sale) {
  const items = Array.isArray(sale.items) ? sale.items : [];
  const itemSubOf = (it) => it.subtotal ?? ((it.qty || 0) * (it.hargaJualSnapshot || 0) - (it.diskonItem || 0));
  const totalBruto = items.reduce((sum, it) => sum + Number(itemSubOf(it) || 0), 0);
  const diskonNota = Number(sale.diskonNota || 0);
  let diskonTeralokasi = 0;

  return items.map((it, index) => {
    const qty = Number(it.qty || 0);
    const hargaJual = Number(it.hargaJualSnapshot || 0);
    const hppUnit = Number(it.hppSnapshot || 0);
    const diskonItem = Number(it.diskonItem || 0);
    const subtotal = Number(it.subtotal ?? ((it.qty || 0) * (it.hargaJualSnapshot || 0) - (it.diskonItem || 0)));
    const alokDiskonNota = index === items.length - 1
      ? diskonNota - diskonTeralokasi
      : totalBruto > 0 ? Math.floor(diskonNota * (subtotal / totalBruto)) : 0;
    diskonTeralokasi += alokDiskonNota;

    const hpp = hppUnit * qty;
    const omzet = subtotal - alokDiskonNota;
    const laba = (hargaJual - hppUnit) * qty - diskonItem - alokDiskonNota;

    return {
      produkId: it.produkId,
      nama: it.nama,
      qty,
      hpp,
      omzet,
      laba,
      diskon: diskonItem + alokDiskonNota
    };
  });
}

/**
 * Total HPP (modal barang terjual) berdasarkan hppSnapshot saat transaksi (INV-1).
 * Exclude void.
 */
export function totalHpp(sales) {
  let total = 0;
  for (const s of sales) {
    if (s.void) continue;
    for (const it of (Array.isArray(s.items) ? s.items : [])) {
      total += Number(it.hppSnapshot || 0) * Number(it.qty || 0);
    }
  }
  return total;
}

/**
 * Total diskon (diskon item + diskon nota). Exclude void.
 */
export function totalDiskonPenjualan(sales) {
  let total = 0;
  for (const s of sales) {
    if (s.void) continue;
    total += Number(s.diskonNota || 0);
    for (const it of (Array.isArray(s.items) ? s.items : [])) {
      total += Number(it.diskonItem || 0);
    }
  }
  return total;
}

/**
 * Total nilai refund retur penjualan (exclude retur batal).
 */
export function totalReturPenjualan(returns = []) {
  let total = 0;
  for (const r of (Array.isArray(returns) ? returns : [])) {
    if (!r || r.batal) continue;
    total += Math.max(0, Number(r.totalRefund || 0));
  }
  return total;
}

/**
 * Total HPP barang retur dengan kondisi 'layak' (kembali ke stok jual).
 */
export function totalHppReturLayak(returns = []) {
  let total = 0;
  for (const r of (Array.isArray(returns) ? returns : [])) {
    if (!r || r.batal) continue;
    if (r.totalHppReturLayak !== undefined && r.totalHppReturLayak !== null) {
      total += Math.max(0, Number(r.totalHppReturLayak || 0));
    } else {
      for (const it of (Array.isArray(r.items) ? r.items : [])) {
        if (it?.kondisi === 'layak') {
          total += Math.max(0, Number(it.hppSnapshot || 0)) * Math.max(0, Number(it.qty || 0));
        }
      }
    }
  }
  return total;
}

/**
 * Nilai aset persediaan (modal tertanam di rak) dari produk aktif.
 * Stok minus di-clamp ke 0 agar tidak mengurangi nilai aset produk lain.
 */
export function hitungNilaiAsetStok(products = []) {
  let totalNilaiAset = 0;
  let totalNilaiJualPotensial = 0;
  let jumlahSkuAktif = 0;
  let jumlahUnitPositif = 0;
  let jumlahSkuMinus = 0;

  for (const p of (Array.isArray(products) ? products : [])) {
    if (!p || p.aktif === false) continue;
    jumlahSkuAktif += 1;
    const stok = Number(p.stok || 0);
    if (stok < 0) {
      jumlahSkuMinus += 1;
      continue;
    }
    if (stok > 0) {
      const hpp = Math.max(0, Number(p.hpp || 0));
      const hargaJual = Math.max(0, Number(p.hargaJual || 0));
      jumlahUnitPositif += stok;
      totalNilaiAset += stok * hpp;
      totalNilaiJualPotensial += stok * hargaJual;
    }
  }

  return {
    totalNilaiAset: Math.round(totalNilaiAset),
    totalNilaiJualPotensial: Math.round(totalNilaiJualPotensial),
    jumlahSkuAktif,
    jumlahUnitPositif,
    jumlahSkuMinus
  };
}

/** 
 * Laba kotor = SUM((hargaJualSnapshot - hppSnapshot)*qty - diskonItem) - diskonNota
 *              - totalReturPenjualan + totalHppReturLayak.
 * diskonNota didistribusi proporsional ke setiap item berdasarkan subtotal.
 * Exclude void. Kompatibel penuh bila `returns` tidak diberikan (default []).
 */
export function labaKotor(sales, returns = []) {
  let laba = 0;
  for (const s of sales) {
    if (s.void) continue;
    for (const row of alokasiItemSale(s)) {
      laba += row.laba;
    }
  }
  if (Array.isArray(returns) && returns.length > 0) {
    laba = laba - totalReturPenjualan(returns) + totalHppReturLayak(returns);
  }
  return laba;
}

/**
 * Laba bersih = laba kotor - biaya operasional.
 * Hanya cashflow keluar kategori 'operasional' yang mengurangi laba.
 * prive, setor_kas, retur_penjualan, & beli_stok DIKECUALIKAN (hindari dobel hitung).
 */
export function labaBersih(sales, cashflow, returns = []) {
  let biaya = 0;
  for (const c of cashflow) {
    if (c.jenis === 'keluar' && c.kategori === 'operasional') biaya += c.nominal;
  }
  return labaKotor(sales, returns) - biaya;
}

/** Produk dgn stok <= stokMin. */
export function stokMenipis(products) {
  return products.filter(p => p.aktif !== false && p.stok <= p.stokMin);
}

/** Produk terlaris (qty terjual tertinggi). */
export function produkTerlaris(sales, limit = 10) {
  const terjual = {};
  for (const s of sales) {
    if (s.void) continue;
    for (const it of (Array.isArray(s.items) ? s.items : [])) {
      if (!terjual[it.produkId]) {
        terjual[it.produkId] = { produkId: it.produkId, nama: it.nama, totalQty: 0, totalOmzet: 0 };
      }
      terjual[it.produkId].totalQty += it.qty;
      terjual[it.produkId].totalOmzet += it.subtotal || 0;
    }
  }
  return Object.values(terjual)
    .sort((a, b) => b.totalQty - a.totalQty)
    .slice(0, limit);
}

/** Total ongkir (pass-through) dari transaksi non-void. */
export function totalOngkir(sales) {
  let total = 0;
  for (const s of sales) {
    if (s.void) continue;
    total += Number(s.ongkir || 0);
  }
  return total;
}

/** Omzet barang murni (tidak mengikutsertakan ongkir pass-through), exclude void. */
export function omzetBarang(sales) {
  let total = 0;
  for (const s of sales) {
    if (s.void) continue;
    const barang = s.totalNetto !== undefined && s.totalNetto !== null
      ? Number(s.totalNetto) - Number(s.ongkir || 0)
      : Number(s.totalBruto || 0) - Number(s.diskonNota || 0);
    total += Math.max(0, barang);
  }
  return total;
}

/** Ringkasan transaksi delivery (exclude void). */
export function ringkasanDelivery(sales) {
  let jumlahDelivery = 0;
  let omzetBarangDelivery = 0;
  let totalOngkirDelivery = 0;
  for (const s of sales) {
    if (s.void) continue;
    if (s.tipeOrder === 'delivery' || Boolean(s.delivery)) {
      jumlahDelivery += 1;
      const ongkir = Number(s.ongkir || 0);
      const barang = s.totalNetto !== undefined && s.totalNetto !== null
        ? Number(s.totalNetto) - ongkir
        : Number(s.totalBruto || 0) - Number(s.diskonNota || 0);
      omzetBarangDelivery += Math.max(0, barang);
      totalOngkirDelivery += ongkir;
    }
  }
  return { jumlahDelivery, omzetBarangDelivery, totalOngkirDelivery };
}

/**
 * Rincian penjualan & HPP per produk (exclude void), memperhitungkan retur penjualan.
 * - Retur 'layak': mengurangi totalQty, totalOmzet, totalHpp, dan totalLaba.
 * - Retur 'rusak': mengurangi totalOmzet dan totalLaba (HPP tetap dihitung sebagai kerugian modal).
 * Diskon nota dialokasikan proporsional sehingga jumlah totalLaba === labaKotor(sales, returns).
 */
export function rincianProdukTerjual(sales, returns = []) {
  const map = {};
  const ensureRow = (produkId, nama) => {
    const key = produkId || nama;
    if (!map[key]) {
      map[key] = {
        produkId,
        nama,
        totalQty: 0,
        totalOmzet: 0,
        totalHpp: 0,
        totalLaba: 0
      };
    }
    return map[key];
  };

  for (const s of sales) {
    if (s.void) continue;
    for (const row of alokasiItemSale(s)) {
      const target = ensureRow(row.produkId, row.nama);
      target.totalQty += row.qty;
      target.totalOmzet += row.omzet;
      target.totalHpp += row.hpp;
      target.totalLaba += row.laba;
    }
  }

  for (const r of (Array.isArray(returns) ? returns : [])) {
    if (!r || r.batal) continue;
    for (const it of (Array.isArray(r.items) ? r.items : [])) {
      const target = ensureRow(it.produkId, it.nama || 'Produk');
      const qtyRetur = Math.max(0, Number(it.qty || 0));
      const refund = Math.max(0, Number(it.subtotalRefund || 0));
      const isLayak = it.kondisi === 'layak';
      const hppLayak = isLayak ? Math.max(0, Number(it.hppSnapshot || 0)) * qtyRetur : 0;

      if (isLayak) {
        target.totalQty -= qtyRetur;
        target.totalHpp -= hppLayak;
      }
      target.totalOmzet -= refund;
      target.totalLaba = target.totalOmzet - target.totalHpp;
    }
  }

  return Object.values(map).sort((a, b) => (b.totalQty - a.totalQty) || (b.totalOmzet - a.totalOmzet));
}

function defaultLocalDayKey(ts) {
  const d = new Date(ts);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0')
  ].join('-');
}

/**
 * Rekap penjualan, HPP, retur, operasional, dan laba bersih per tanggal lokal.
 * Mendukung signature:
 *   rekapHarian(sales, cashflow = [], returns = [], formatDayKey = defaultLocalDayKey)
 *   rekapHarian(sales, cashflow = [], formatDayKey) (backward-compatible)
 */
export function rekapHarian(sales, cashflow = [], returnsOrFormatter = [], maybeFormatDayKey = defaultLocalDayKey) {
  let returns = [];
  let formatDayKey = maybeFormatDayKey;
  if (typeof returnsOrFormatter === 'function') {
    formatDayKey = returnsOrFormatter;
  } else if (Array.isArray(returnsOrFormatter)) {
    returns = returnsOrFormatter;
  }

  const days = {};
  const ensureDay = (tanggal) => {
    if (!days[tanggal]) {
      days[tanggal] = {
        tanggal,
        totalTransaksi: 0,
        totalQty: 0,
        omzet: 0,
        hpp: 0,
        labaKotor: 0,
        biayaOperasional: 0,
        labaBersih: 0
      };
    }
    return days[tanggal];
  };

  for (const s of sales) {
    if (s.void) continue;
    const day = ensureDay(formatDayKey(s.tanggal));
    day.totalTransaksi += 1;
    const allocated = alokasiItemSale(s);
    const totalBruto = (Array.isArray(s.items) ? s.items : []).reduce((sum, it) => sum + Number(it.subtotal || 0), 0);
    const barang = s.totalNetto !== undefined && s.totalNetto !== null
      ? Number(s.totalNetto) - Number(s.ongkir || 0)
      : Math.max(0, totalBruto - Number(s.diskonNota || 0));
    day.omzet += Math.max(0, barang);
    for (const row of allocated) {
      day.totalQty += row.qty;
      day.hpp += row.hpp;
      day.labaKotor += row.laba;
    }
  }

  for (const r of returns) {
    if (!r || r.batal) continue;
    const day = ensureDay(formatDayKey(r.tanggal));
    const refundTotal = Math.max(0, Number(r.totalRefund || 0));
    let qtyLayak = 0;
    let hppLayak = 0;
    for (const it of (Array.isArray(r.items) ? r.items : [])) {
      if (it?.kondisi === 'layak') {
        const q = Math.max(0, Number(it.qty || 0));
        qtyLayak += q;
        hppLayak += Math.max(0, Number(it.hppSnapshot || 0)) * q;
      }
    }
    day.totalQty -= qtyLayak;
    day.omzet -= refundTotal;
    day.hpp -= hppLayak;
    day.labaKotor = day.labaKotor - refundTotal + hppLayak;
  }

  for (const c of cashflow) {
    if (c.jenis === 'keluar' && c.kategori === 'operasional') {
      const day = ensureDay(formatDayKey(c.tanggal));
      day.biayaOperasional += Number(c.nominal || 0);
    }
  }

  return Object.values(days)
    .map(d => ({ ...d, labaBersih: d.labaKotor - d.biayaOperasional }))
    .sort((a, b) => a.tanggal.localeCompare(b.tanggal));
}

/**
 * Rincian per transaksi (exclude void, urut terbaru dulu).
 */
export function rincianTransaksi(sales) {
  const out = [];
  for (const s of sales) {
    if (s.void) continue;
    const allocated = alokasiItemSale(s);
    const totalQty = allocated.reduce((sum, r) => sum + r.qty, 0);
    const hpp = allocated.reduce((sum, r) => sum + r.hpp, 0);
    const laba = allocated.reduce((sum, r) => sum + r.laba, 0);
    const diskon = Number(s.diskonNota || 0) + (Array.isArray(s.items) ? s.items : []).reduce((sum, it) => sum + Number(it.diskonItem || 0), 0);
    const totalBruto = (Array.isArray(s.items) ? s.items : []).reduce((sum, it) => sum + Number(it.subtotal || 0), 0);
    const ongkir = Number(s.ongkir || 0);
    const barang = s.totalNetto !== undefined && s.totalNetto !== null
      ? Number(s.totalNetto) - ongkir
      : Math.max(0, totalBruto - Number(s.diskonNota || 0));
    const omzet = Math.max(0, barang);
    const metodeList = [...new Set((Array.isArray(s.pembayaran) ? s.pembayaran : []).map(p => p.metode).filter(Boolean))];

    out.push({
      id: s.id,
      noStruk: s.noStruk,
      tanggal: s.tanggal,
      kasir: s.kasir || '-',
      tipeOrder: s.tipeOrder || (s.delivery ? 'delivery' : 'walkin'),
      ongkir,
      totalQty,
      metode: metodeList.join(', ') || '-',
      omzet,
      hpp,
      labaKotor: laba,
      diskon
    });
  }
  return out.sort((a, b) => (b.tanggal || 0) - (a.tanggal || 0));
}

function escapeCSVField(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[;"\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * Format ringkasan laporan, HPP, rekap harian, & produk terjual menjadi CSV (delimiter ';' Excel Indonesia).
 */
export function buildLaporanCSV({
  dariLabel,
  sampaiLabel,
  laporan,
  produkTerlaris: terlaris = [],
  rincianProduk = [],
  rekapHarian: harian = []
}) {
  const totalHppVal = laporan.totalHpp ?? Math.max(0, (laporan.omzet || 0) - (laporan.labaKotor || 0));
  const rows = [
    ['Laporan POS Retail UMKM'],
    ['Periode', `${dariLabel} s.d. ${sampaiLabel}`],
    [],
    ['Ringkasan', 'Nilai'],
    ['Total Transaksi', laporan.totalTransaksi],
  ];
  if (laporan.totalQty !== undefined) {
    rows.push(['Total Qty Terjual', laporan.totalQty]);
  }
  rows.push(['Omzet', laporan.omzet]);
  if (Number(laporan.totalRetur || 0) > 0) {
    rows.push(['Total Retur Penjualan', Number(laporan.totalRetur)]);
  }
  if (Number(laporan.totalOngkir || 0) > 0) {
    rows.push(['Total Ongkir (Pass-through)', Number(laporan.totalOngkir)]);
  }
  rows.push(
    ['Total HPP (Modal)', totalHppVal],
    ['Laba Kotor', laporan.labaKotor],
    ['Biaya Operasional', laporan.biayaOperasional],
    ['Laba Bersih', laporan.labaBersih],
    [],
    ['Metode Bayar', 'Penerimaan']
  );

  const metodeEntries = Object.entries(laporan.perMetode || {});
  if (metodeEntries.length === 0) {
    rows.push(['-', 0]);
  } else {
    for (const [metode, total] of metodeEntries) {
      rows.push([metode, total]);
    }
  }

  if (harian.length > 0) {
    rows.push([], ['Rekap Harian', 'Transaksi', 'Qty', 'Omzet', 'HPP (Modal)', 'Laba Kotor', 'Operasional', 'Laba Bersih']);
    for (const d of harian) {
      rows.push([d.tanggal, d.totalTransaksi, d.totalQty, d.omzet, d.hpp, d.labaKotor, d.biayaOperasional, d.labaBersih]);
    }
  }

  if (rincianProduk.length > 0) {
    rows.push([], ['Rincian Produk Terjual', 'Qty Terjual', 'Omzet', 'HPP (Modal)', 'Laba Kotor', 'Margin (%)']);
    for (const p of rincianProduk) {
      const margin = p.totalOmzet > 0 ? Math.round((p.totalLaba / p.totalOmzet) * 1000) / 10 : 0;
      rows.push([p.nama, p.totalQty, p.totalOmzet, p.totalHpp, p.totalLaba, margin]);
    }
  } else {
    rows.push([], ['Produk Terlaris', 'Qty Terjual', 'Omzet']);
    if (terlaris.length === 0) {
      rows.push(['-', 0, 0]);
    } else {
      for (const p of terlaris) {
        rows.push([p.nama, p.totalQty, p.totalOmzet]);
      }
    }
  }

  return rows.map(r => r.map(escapeCSVField).join(';')).join('\n');
}
