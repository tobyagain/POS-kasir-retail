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

/** 
 * Laba kotor = SUM((hargaJualSnapshot - hppSnapshot)*qty - diskonItem) - diskonNota.
 * diskonNota didistribusi proporsional ke setiap item berdasarkan subtotal.
 * Exclude void.
 */
export function labaKotor(sales) {
  let laba = 0;
  for (const s of sales) {
    if (s.void) continue;
    
    const items = Array.isArray(s.items) ? s.items : [];
    const totalBruto = items.reduce((sum, it) => sum + (it.subtotal || 0), 0);
    const diskonNota = s.diskonNota || 0;
    let diskonTeralokasi = 0;
    items.forEach((it, index) => {
      const labaItem = (it.hargaJualSnapshot - it.hppSnapshot) * it.qty - (it.diskonItem || 0);
      const alokDiskonNota = index === items.length - 1
        ? diskonNota - diskonTeralokasi
        : totalBruto > 0 ? Math.floor(diskonNota * (it.subtotal / totalBruto)) : 0;
      diskonTeralokasi += alokDiskonNota;
      laba += labaItem - alokDiskonNota;
    });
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
