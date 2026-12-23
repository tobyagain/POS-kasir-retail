// whatsapp.js — formatter nomor WA, pesan ringkasan order, dan URL wa.me (fungsi murni, tanpa emoji)

function formatRupiah(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
}

function isOrderPaid(record) {
  if (record.statusBayar === 'lunas') return true;
  if (record.statusBayar === 'belum_bayar') return false;
  return Boolean(record.noStruk) || (Array.isArray(record.pembayaran) && record.pembayaran.length > 0);
}

/**
 * Normalisasi nomor telepon ke format WhatsApp internasional (mis. 628123456789).
 * Mengembalikan string kosong jika digit kurang dari 8.
 */
export function formatPhoneToWa(phone) {
  let digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('0')) {
    digits = '62' + digits.slice(1);
  } else if (digits.startsWith('8')) {
    digits = '62' + digits;
  }
  if (digits.length < 8) return '';
  return digits;
}

/**
 * Bangun teks pesan WhatsApp ringkas dan sopan dalam Bahasa Indonesia (tanpa emoji).
 */
export function buildWaOrderMessage(record = {}, toko = {}) {
  const safeRecord = record && typeof record === 'object' ? record : {};
  const safeToko = toko && typeof toko === 'object' ? toko : {};
  const d = safeRecord.delivery && typeof safeRecord.delivery === 'object' ? safeRecord.delivery : {};

  const storeName = String(safeToko.nama || 'Toko Saya').trim();
  const docNo = safeRecord.noStruk || safeRecord.noOrder || d.noOrder || 'DRAFT';
  const paid = isOrderPaid(safeRecord);
  const isDelivery = safeRecord.tipeOrder === 'delivery' || Boolean(safeRecord.delivery);

  const items = (Array.isArray(safeRecord.items) ? safeRecord.items : []).map(it => {
    const qty = Number(it.qty || 0);
    const harga = Number(it.hargaJualSnapshot ?? it.hargaJual ?? it.harga ?? 0);
    const diskonItem = Number(it.diskonItem || 0);
    const subtotal = it.subtotal !== undefined && it.subtotal !== null
      ? Number(it.subtotal)
      : Math.max(0, qty * harga - diskonItem);
    return {
      nama: it.nama || 'Produk',
      qty,
      subtotal
    };
  });

  const totalBruto = safeRecord.totalBruto !== undefined && safeRecord.totalBruto !== null
    ? Number(safeRecord.totalBruto)
    : items.reduce((sum, it) => sum + it.subtotal, 0);
  const diskonNota = Number(safeRecord.diskonNota || 0);
  const ongkir = Number(safeRecord.ongkir || 0);
  const totalNetto = safeRecord.totalNetto !== undefined && safeRecord.totalNetto !== null
    ? Number(safeRecord.totalNetto)
    : Math.max(0, totalBruto - diskonNota) + ongkir;

  const lines = [];
  lines.push(`*${storeName}*`);
  lines.push(`No. Order: ${docNo}`);

  if (isDelivery && (d.nama || d.alamat)) {
    lines.push('');
    lines.push('Penerima:');
    if (d.nama) lines.push(`Nama: ${d.nama}`);
    if (d.telepon) lines.push(`HP: ${d.telepon}`);
    if (d.alamat) lines.push(`Alamat: ${d.alamat}`);
  }

  if (items.length > 0) {
    lines.push('');
    lines.push('Rincian Pesanan:');
    for (const it of items) {
      lines.push(`- ${it.qty}x ${it.nama} = ${formatRupiah(it.subtotal)}`);
    }
  }

  lines.push('');
  if (diskonNota > 0) {
    lines.push(`Diskon: -${formatRupiah(diskonNota)}`);
  }
  if (ongkir > 0) {
    lines.push(`Ongkir: ${formatRupiah(ongkir)}`);
  }
  lines.push(`*Total Tagihan: ${formatRupiah(totalNetto)}*`);

  lines.push('');
  if (!paid) {
    lines.push('Status: *BELUM BAYAR*');
    const rekening = String(safeToko.rekening || '').trim();
    if (rekening) {
      lines.push('');
      lines.push('Pembayaran dapat ditransfer ke:');
      lines.push(rekening);
    }
    lines.push('');
    lines.push('Mohon konfirmasi setelah melakukan transfer agar pesanan segera kami proses. Terima kasih.');
  } else if (d.resi) {
    lines.push('Status: *LUNAS*');
    if (d.kurir) lines.push(`Kurir: ${d.kurir}`);
    lines.push(`No. Resi: ${d.resi}`);
    lines.push('');
    lines.push(`Terima kasih telah berbelanja di ${storeName}.`);
  } else {
    lines.push('Status: *LUNAS*');
    lines.push(`Terima kasih telah berbelanja di ${storeName}.`);
  }

  return lines.join('\n');
}

/**
 * Bangun tautan WhatsApp `wa.me` dari nomor telepon dan isi pesan.
 */
export function buildWaUrl(phone, text = '') {
  const waPhone = formatPhoneToWa(phone);
  const encoded = encodeURIComponent(String(text ?? ''));
  return waPhone
    ? `https://wa.me/${waPhone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}
