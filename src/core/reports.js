// core/reports.js — agregasi laporan. FUNGSI MURNI. Baca hppSnapshot/hargaSnapshot
// dari transaksi (INV-1/2), TIDAK dari master produk. Exclude void.

export function alokasiPembayaranNetto(sale) {
  const payments = Array.isArray(sale.pembayaran) ? sale.pembayaran : [];
  const totalDibayar = payments.reduce((sum, p) => sum + Number(p.jumlah || 0), 0);
  const totalNetto = Number(sale.totalNetto ?? totalDibayar);
  if (totalDibayar <= 0 || totalNetto < 0) return [];
  let allocated = 0;
  return payments.map((p, index) => {
    const jumlah = index === payments.length - 1
      ? totalNetto - allocated
      : Math.floor(totalNetto * p.jumlah / totalDibayar);
    allocated += jumlah;
    return { ...p, jumlah };
  });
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
 * Laba kotor = SUM((hargaJualSnapshot - hppSnapshot)*qty - diskonItem) - diskonNota.
 * diskonNota didistribusi proporsional ke setiap item berdasarkan subtotal.
 * Exclude void.
 */
export function labaKotor(sales) {
  let laba = 0;
  for (const s of sales) {
    if (s.void) continue;
    for (const row of alokasiItemSale(s)) {
      laba += row.laba;
    }
  }
  return laba;
}

/**
 * Laba bersih = laba kotor - biaya operasional.
 * Hanya cashflow keluar kategori 'operasional' yang mengurangi laba.
 * prive & beli_stok DIKECUALIKAN (hindari dobel hitung — stok sudah lewat HPP).
 */
export function labaBersih(sales, cashflow) {
  let biaya = 0;
  for (const c of cashflow) {
    if (c.jenis === 'keluar' && c.kategori === 'operasional') biaya += c.nominal;
  }
  return labaKotor(sales) - biaya;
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
 * Rincian penjualan & HPP per produk (exclude void).
 * Diskon nota dialokasikan proporsional sehingga jumlah totalLaba === labaKotor(sales).
 */
export function rincianProdukTerjual(sales) {
  const map = {};
  for (const s of sales) {
    if (s.void) continue;
    for (const row of alokasiItemSale(s)) {
      const key = row.produkId || row.nama;
      if (!map[key]) {
        map[key] = {
          produkId: row.produkId,
          nama: row.nama,
          totalQty: 0,
          totalOmzet: 0,
          totalHpp: 0,
          totalLaba: 0
        };
      }
      map[key].totalQty += row.qty;
      map[key].totalOmzet += row.omzet;
      map[key].totalHpp += row.hpp;
      map[key].totalLaba += row.laba;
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
 * Rekap penjualan, HPP, operasional, dan laba bersih per tanggal lokal.
 */
export function rekapHarian(sales, cashflow = [], formatDayKey = defaultLocalDayKey) {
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
  if (Number(laporan.totalOngkir || 0) > 0) {
    rows.push(['Total Ongkir (Pass-through)', Number(laporan.totalOngkir)]);
  }
  rows.push(
    ['Total HPP (Modal)', totalHppVal],
    ['Laba Kotor', laporan.labaKotor],
    ['Biaya Operasional', laporan.biayaOperasional],
    ['Laba Bersih', laporan.labaBersih],
    [],
    ['Metode Bayar', 'Omzet']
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
