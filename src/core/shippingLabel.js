// shippingLabel.js — builder dokumen label pengiriman netral tanpa harga (kompatibel renderESCPOS & renderHTML)

function isOrderPaid(record) {
  if (record.statusBayar === 'lunas') return true;
  if (record.statusBayar === 'belum_bayar') return false;
  return Boolean(record.noStruk) || (Array.isArray(record.pembayaran) && record.pembayaran.length > 0);
}

/**
 * Bangun dokumen label pengiriman untuk printer thermal 58mm/80mm atau preview HTML.
 * Sengaja tidak menampilkan harga maupun total tagihan.
 */
export function buildShippingLabel(record = {}, toko = {}) {
  const safeRecord = record && typeof record === 'object' ? record : {};
  const safeToko = toko && typeof toko === 'object' ? toko : {};
  const d = safeRecord.delivery && typeof safeRecord.delivery === 'object' ? safeRecord.delivery : {};

  const paid = isOrderPaid(safeRecord);
  const noDokumen = safeRecord.noStruk || safeRecord.noOrder || d.noOrder || 'DRAFT';
  const items = Array.isArray(safeRecord.items) ? safeRecord.items : [];
  const totalQty = items.reduce((sum, it) => sum + (Number(it?.qty) || 0), 0);

  const lines = [];

  // Header label
  lines.push({ type: 'text', content: 'LABEL PENGIRIMAN', align: 'center', bold: true });
  if (d.kurir) lines.push({ type: 'text', content: `Kurir: ${d.kurir}`, align: 'center' });
  lines.push({ type: 'text', content: `No: ${noDokumen}`, align: 'center' });
  if (d.resi) lines.push({ type: 'text', content: `Resi: ${d.resi}`, align: 'center' });
  lines.push({ type: 'separator' });

  // Penerima
  lines.push({ type: 'text', content: 'KEPADA:', bold: true });
  if (d.nama) lines.push({ type: 'text', content: String(d.nama), size: 'large', bold: true });
  if (d.telepon) lines.push({ type: 'text', content: `HP: ${d.telepon}` });
  if (d.alamat) lines.push({ type: 'text', content: `Alamat: ${d.alamat}` });
  lines.push({ type: 'separator' });

  // Pengirim
  lines.push({ type: 'text', content: 'PENGIRIM:', bold: true });
  lines.push({ type: 'text', content: String(safeToko.nama || 'Toko Saya') });
  if (safeToko.telp) lines.push({ type: 'text', content: `HP: ${safeToko.telp}` });
  lines.push({ type: 'separator' });

  // Isi paket (tanpa harga)
  lines.push({ type: 'text', content: `ISI PAKET (${totalQty} pcs):`, bold: true });
  for (const item of items) {
    const qty = Number(item?.qty) || 0;
    const nama = item?.nama || 'Produk';
    lines.push({ type: 'text', content: `- ${qty}x ${nama}` });
  }
  if (d.catatan) lines.push({ type: 'text', content: `Catatan: ${d.catatan}` });
  lines.push({ type: 'separator' });

  // Status bayar
  lines.push({
    type: 'text',
    content: paid ? 'STATUS: LUNAS' : 'STATUS: BELUM BAYAR',
    align: 'center',
    bold: true
  });

  return lines;
}
