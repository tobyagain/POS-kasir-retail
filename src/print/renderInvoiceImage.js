// renderInvoiceImage.js — builder data invoice murni + renderer PNG HTML5 Canvas (tanpa dependency)

const LOGICAL_WIDTH = 540;
const SCALE = 2; // 1080px tajam untuk kirim lewat WhatsApp
const MAX_CANVAS_HEIGHT = 14000; // Guard agar WebView/Chromium tidak crash pada order sangat panjang
const PADDING = 28;
const FONT_FAMILY = '"Plus Jakarta Sans", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif';

const COLORS = {
  bg: '#ffffff',
  surface: '#f8fafc',
  border: '#e2e8f0',
  textPrimary: '#0f172a',
  textSecondary: '#334155',
  textMuted: '#64748b',
  teal: '#0d9488',
  tealSoft: '#f0fdfa',
  tealBorder: '#99f6e4',
  lunasText: '#059669',
  lunasBg: '#ecfdf5',
  lunasBorder: '#a7f3d0',
  pendingText: '#d97706',
  pendingBg: '#fffbeb',
  pendingBorder: '#fde68a'
};

/**
 * FUNGSI MURNI — normalisasi sale (lunas), deliveryOrder (pending), atau draft preview
 * menjadi struktur invoice siap render. Aman dijalankan di Node tanpa DOM.
 */
export function buildInvoiceData(record = {}, toko = {}) {
  const safeRecord = record && typeof record === 'object' ? record : {};
  const safeToko = toko && typeof toko === 'object' ? toko : {};
  const d = safeRecord.delivery && typeof safeRecord.delivery === 'object' ? safeRecord.delivery : {};

  let statusBayar = 'belum_bayar';
  if (safeRecord.statusBayar === 'lunas' || safeRecord.statusBayar === 'belum_bayar') {
    statusBayar = safeRecord.statusBayar;
  } else if (safeRecord.noStruk || (Array.isArray(safeRecord.pembayaran) && safeRecord.pembayaran.length > 0)) {
    statusBayar = 'lunas';
  }

  const noDokumen = safeRecord.noStruk || safeRecord.noOrder || d.noOrder || 'DRAFT';

  const items = (Array.isArray(safeRecord.items) ? safeRecord.items : []).map(it => {
    const qty = Number(it.qty || 0);
    const hargaJualSnapshot = Number(it.hargaJualSnapshot ?? it.hargaJual ?? it.harga ?? 0);
    const diskonItem = Number(it.diskonItem || 0);
    const subtotal = it.subtotal !== undefined && it.subtotal !== null
      ? Number(it.subtotal)
      : Math.max(0, qty * hargaJualSnapshot - diskonItem);
    return {
      ...it,
      nama: it.nama || 'Produk',
      qty,
      hargaJualSnapshot,
      diskonItem,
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

  const isDelivery = safeRecord.tipeOrder === 'delivery' || ongkir > 0 || Boolean(d.nama || d.alamat);
  const judulDokumen = isDelivery ? 'DELIVERY ORDER' : 'NOTA PENJUALAN';

  const pembayaran = Array.isArray(safeRecord.pembayaran) ? safeRecord.pembayaran.map(p => ({ ...p })) : [];
  const kembalian = Number(safeRecord.kembalian || 0);
  const showLunasStamp = statusBayar === 'lunas';
  const paidAt = showLunasStamp ? (safeRecord.dilunasiPada || safeRecord.tanggal || Date.now()) : null;

  return {
    noDokumen,
    isDelivery,
    judulDokumen,
    statusBayar,
    showLunasStamp,
    paidAt,
    tanggal: safeRecord.tanggal || null,
    kasir: safeRecord.kasir || '',
    toko: {
      nama: safeToko.nama || 'Toko Saya',
      alamat: safeToko.alamat || '',
      telp: safeToko.telp || '',
      rekening: safeToko.rekening || ''
    },
    delivery: {
      customerId: d.customerId || null,
      nama: d.nama || '',
      telepon: d.telepon || '',
      alamat: d.alamat || '',
      kurir: d.kurir || '',
      resi: d.resi || '',
      catatan: d.catatan || '',
      statusKirim: d.statusKirim || (statusBayar === 'lunas' ? 'diproses' : 'menunggu_bayar')
    },
    items,
    totalBruto,
    diskonNota,
    ongkir,
    totalNetto,
    pembayaran,
    kembalian
  };
}

function formatRupiah(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
}

function formatTanggal(ts) {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

const BULAN_PENDEK = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function formatStampTanggal(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const tgl = String(d.getDate()).padStart(2, '0');
  const bln = BULAN_PENDEK[d.getMonth()];
  const thn = d.getFullYear();
  const jam = String(d.getHours()).padStart(2, '0');
  const mnt = String(d.getMinutes()).padStart(2, '0');
  return `${tgl} ${bln} ${thn} · ${jam}:${mnt}`;
}

/**
 * Gambar cap stempel tinta resmi "LUNAS" miring -14° pada canvas.
 * Dipanggil HANYA ketika `invoiceData.showLunasStamp === true`.
 */
function drawLunasStamp(ctx, centerX, centerY, paidAt) {
  const w = 176;
  const h = 68;
  const r = 8;
  const inset = 5;
  const dateLabel = formatStampTanggal(paidAt);

  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.rotate((-14 * Math.PI) / 180);

  // Outer rounded rect + subtle emerald ink tint
  drawRoundedRect(ctx, -w / 2, -h / 2, w, h, r);
  ctx.fillStyle = 'rgba(5, 150, 105, 0.08)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(5, 150, 105, 0.78)';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Inner border inset 5px
  drawRoundedRect(ctx, -w / 2 + inset, -h / 2 + inset, w - inset * 2, h - inset * 2, Math.max(2, r - 4));
  ctx.strokeStyle = 'rgba(5, 150, 105, 0.55)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Teks utama "L U N A S"
  ctx.fillStyle = 'rgba(5, 150, 105, 0.82)';
  ctx.font = `900 28px ${FONT_FAMILY}`;
  ctx.fillText('L U N A S', 0, dateLabel ? -9 : 1);

  if (dateLabel) {
    // Garis tipis horizontal di bawah LUNAS
    ctx.strokeStyle = 'rgba(5, 150, 105, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-w / 2 + 20, 7);
    ctx.lineTo(w / 2 - 20, 7);
    ctx.stroke();

    // Tanggal/jam pelunasan
    ctx.fillStyle = 'rgba(5, 150, 105, 0.78)';
    ctx.font = `700 10px ${FONT_FAMILY}`;
    ctx.fillText(dateLabel, 0, 18);
  }

  ctx.restore();
}

function capitalize(str) {
  const s = String(str || '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function breakLongWord(ctx, word, maxWidth) {
  const chunks = [];
  let current = '';
  for (const ch of word) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current) {
      chunks.push(current);
      current = ch;
    } else {
      current = test;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function wrapText(ctx, text, maxWidth) {
  const raw = String(text || '');
  if (!raw) return [];
  const paragraphs = raw.split(/\r?\n/);
  const lines = [];

  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth) {
        line = test;
      } else {
        if (line) lines.push(line);
        if (ctx.measureText(word).width > maxWidth) {
          const parts = breakLongWord(ctx, word, maxWidth);
          lines.push(...parts.slice(0, -1));
          line = parts[parts.length - 1] || '';
        } else {
          line = word;
        }
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

/**
 * Render `invoiceData` ke elemen `<canvas>` 540px logis (scale 2x -> 1080px).
 * Melakukan measure pass lebih dulu agar tinggi dinamis & teks panjang tidak terpotong.
 * Mendukung `options.logoImage` opsional (Image/HTMLImageElement/Canvas yang sudah termuat).
 */
export function renderInvoiceCanvas(invoiceData, options = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = LOGICAL_WIDTH * SCALE;
  canvas.height = 400 * SCALE;
  const ctx = canvas.getContext('2d');

  const logoImage = options && options.logoImage ? options.logoImage : null;
  const hasLogo = Boolean(logoImage && logoImage.width > 0 && logoImage.height > 0);
  const logoSize = 42;
  const logoGap = 10;
  const logoOffset = hasLogo ? logoSize + logoGap : 0; // 52px -> text di PADDING + 52
  const headerTextX = PADDING + logoOffset;

  const contentW = LOGICAL_WIDTH - PADDING * 2;
  const isLunas = invoiceData.statusBayar === 'lunas';

  const measure = (font, text, maxW) => {
    ctx.font = font;
    return wrapText(ctx, text, maxW);
  };

  // --- Pre-measure semua teks dinamis ---
  const badgeText = isLunas ? 'LUNAS' : 'BELUM BAYAR';
  ctx.font = `700 12px ${FONT_FAMILY}`;
  const badgeW = Math.ceil(ctx.measureText(badgeText).width + 26);
  const badgeH = 28;
  const headerTextW = contentW - badgeW - 14 - logoOffset;

  const storeNameLines = measure(`800 22px ${FONT_FAMILY}`, invoiceData.toko.nama, headerTextW);
  const storeAddrLines = invoiceData.toko.alamat
    ? measure(`400 12.5px ${FONT_FAMILY}`, invoiceData.toko.alamat, headerTextW)
    : [];
  const storeTelpLines = invoiceData.toko.telp
    ? measure(`500 12.5px ${FONT_FAMILY}`, `Telp/WA: ${invoiceData.toko.telp}`, headerTextW)
    : [];

  const d = invoiceData.delivery || {};
  const cardInnerW = contentW - 32;
  const recipNameLines = d.nama ? measure(`700 14.5px ${FONT_FAMILY}`, d.nama, cardInnerW) : [];
  const recipTelpLines = d.telepon ? measure(`500 13px ${FONT_FAMILY}`, `HP/WA: ${d.telepon}`, cardInnerW) : [];
  const recipAddrLines = d.alamat ? measure(`400 13px ${FONT_FAMILY}`, d.alamat, cardInnerW) : [];
  const recipKurirLines = d.kurir ? measure(`500 12.5px ${FONT_FAMILY}`, `Kurir: ${d.kurir}`, cardInnerW) : [];
  const recipResiLines = d.resi ? measure(`500 12.5px ${FONT_FAMILY}`, `Resi: ${d.resi}`, cardInnerW) : [];
  const recipCatatanLines = d.catatan ? measure(`italic 400 12.5px ${FONT_FAMILY}`, `Catatan: ${d.catatan}`, cardInnerW) : [];

  const itemNameMaxW = contentW - 135;
  const measuredItems = invoiceData.items.map(it => {
    const nameLines = measure(`600 13.5px ${FONT_FAMILY}`, it.nama, itemNameMaxW);
    const metaText = `${it.qty} × ${formatRupiah(it.hargaJualSnapshot)}`;
    const hasDiskon = Number(it.diskonItem || 0) > 0;
    const height = Math.max(40, nameLines.length * 18 + 18 + (hasDiskon ? 15 : 0) + 12);
    return { ...it, nameLines, metaText, hasDiskon, height };
  });

  const rekeningLines = !isLunas && invoiceData.toko.rekening
    ? measure(`500 12.5px ${FONT_FAMILY}`, invoiceData.toko.rekening, contentW - 32)
    : [];

  // --- Hitung tinggi total ---
  let y = 0;
  y += 8; // top accent bar
  y += 24; // top padding
  const headerH = Math.max(
    badgeH + 6,
    hasLogo ? logoSize : 0,
    storeNameLines.length * 27 + (storeAddrLines.length ? 4 + storeAddrLines.length * 17 : 0) + (storeTelpLines.length ? 2 + storeTelpLines.length * 17 : 0)
  );
  y += headerH + 18;

  // Subheader band (DELIVERY ORDER / No / Tanggal)
  const subheaderH = invoiceData.kasir ? 68 : 54;
  y += subheaderH + 16;

  // Card penerima
  const hasRecipInfo = recipNameLines.length || recipTelpLines.length || recipAddrLines.length || recipKurirLines.length || recipResiLines.length || recipCatatanLines.length;
  let recipCardH = 0;
  if (hasRecipInfo) {
    recipCardH = 14 + 16; // top pad + "Kepada:"
    if (recipNameLines.length) recipCardH += recipNameLines.length * 20 + 2;
    if (recipTelpLines.length) recipCardH += recipTelpLines.length * 18 + 2;
    if (recipAddrLines.length) recipCardH += recipAddrLines.length * 18 + 4;
    if (recipKurirLines.length || recipResiLines.length || recipCatatanLines.length) {
      recipCardH += 6;
      if (recipKurirLines.length) recipCardH += recipKurirLines.length * 17 + 2;
      if (recipResiLines.length) recipCardH += recipResiLines.length * 17 + 2;
      if (recipCatatanLines.length) recipCardH += recipCatatanLines.length * 17 + 2;
    }
    recipCardH += 12; // bottom pad
    y += recipCardH + 18;
  }

  // Tabel item
  y += 26; // header tabel
  for (const it of measuredItems) y += it.height;
  y += 14;

  const showOngkirRow = Boolean(invoiceData.isDelivery || invoiceData.ongkir > 0);

  // Ringkasan
  y += 24; // subtotal barang
  if (invoiceData.diskonNota > 0) y += 22;
  if (showOngkirRow) y += 22; // ongkir
  y += 14; // divider + gap
  y += 34; // TOTAL TAGIHAN
  y += 22;

  // Footer
  let paymentBoxH = 0;
  if (isLunas && invoiceData.pembayaran.length > 0) {
    const showKembalian = invoiceData.kembalian > 0;
    paymentBoxH = 14 + 18 + invoiceData.pembayaran.length * 20 + (showKembalian ? 20 : 0) + 12;
    y += paymentBoxH + 18;
  } else if (rekeningLines.length > 0) {
    paymentBoxH = 14 + 18 + rekeningLines.length * 18 + 12;
    y += paymentBoxH + 18;
  }

  y += 22; // ucapan penutup
  y += 26; // bottom padding

  const logicalHeight = Math.ceil(y);
  const effectiveScale = logicalHeight * SCALE > MAX_CANVAS_HEIGHT
    ? Math.max(0.5, MAX_CANVAS_HEIGHT / logicalHeight)
    : SCALE;
  const isHeightTruncated = logicalHeight * effectiveScale > MAX_CANVAS_HEIGHT;
  const finalLogicalHeight = isHeightTruncated ? logicalHeight + 28 : logicalHeight;
  const finalPixelHeight = Math.min(MAX_CANVAS_HEIGHT, Math.ceil(finalLogicalHeight * effectiveScale));

  // --- Resize canvas & draw pass ---
  canvas.width = Math.ceil(LOGICAL_WIDTH * effectiveScale);
  canvas.height = finalPixelHeight;
  ctx.scale(effectiveScale, effectiveScale);
  ctx.textBaseline = 'top';

  // Background putih bersih
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, LOGICAL_WIDTH, logicalHeight);

  // Top accent strip
  ctx.fillStyle = COLORS.teal;
  ctx.fillRect(0, 0, LOGICAL_WIDTH, 8);

  let cy = 32;

  // Logo toko opsional (kiri atas, 42x42 rounded-rect)
  if (hasLogo) {
    ctx.save();
    drawRoundedRect(ctx, PADDING, cy, logoSize, logoSize, 8);
    ctx.fillStyle = COLORS.bg;
    ctx.fill();
    ctx.clip();

    const scale = Math.min(logoSize / logoImage.width, logoSize / logoImage.height);
    const drawW = logoImage.width * scale;
    const drawH = logoImage.height * scale;
    const drawX = PADDING + (logoSize - drawW) / 2;
    const drawY = cy + (logoSize - drawH) / 2;
    ctx.drawImage(logoImage, drawX, drawY, drawW, drawH);
    ctx.restore();

    ctx.save();
    drawRoundedRect(ctx, PADDING, cy, logoSize, logoSize, 8);
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  // Header toko (kiri, geser ke PADDING + 52 bila ada logo)
  ctx.fillStyle = COLORS.textPrimary;
  ctx.font = `800 22px ${FONT_FAMILY}`;
  for (const line of storeNameLines) {
    ctx.fillText(line, headerTextX, cy);
    cy += 27;
  }
  if (storeAddrLines.length) {
    cy += 4;
    ctx.fillStyle = COLORS.textMuted;
    ctx.font = `400 12.5px ${FONT_FAMILY}`;
    for (const line of storeAddrLines) {
      ctx.fillText(line, headerTextX, cy);
      cy += 17;
    }
  }
  if (storeTelpLines.length) {
    cy += 2;
    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = `500 12.5px ${FONT_FAMILY}`;
    for (const line of storeTelpLines) {
      ctx.fillText(line, headerTextX, cy);
      cy += 17;
    }
  }

  // Badge status (kanan atas)
  const badgeX = LOGICAL_WIDTH - PADDING - badgeW;
  const badgeY = 32;
  drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 6);
  ctx.fillStyle = isLunas ? COLORS.lunasBg : COLORS.pendingBg;
  ctx.fill();
  ctx.strokeStyle = isLunas ? COLORS.lunasBorder : COLORS.pendingBorder;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.fillStyle = isLunas ? COLORS.lunasText : COLORS.pendingText;
  ctx.font = `700 12px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  cy = 32 + headerH + 18;

  // Subheader band
  drawRoundedRect(ctx, PADDING, cy, contentW, subheaderH, 8);
  ctx.fillStyle = COLORS.tealSoft;
  ctx.fill();
  ctx.strokeStyle = COLORS.tealBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = COLORS.teal;
  ctx.font = `700 11.5px ${FONT_FAMILY}`;
  ctx.fillText(invoiceData.judulDokumen || (invoiceData.isDelivery ? 'DELIVERY ORDER' : 'NOTA PENJUALAN'), PADDING + 14, cy + 12);

  ctx.fillStyle = COLORS.textPrimary;
  ctx.font = `700 14.5px ${FONT_FAMILY}`;
  ctx.fillText(invoiceData.noDokumen, PADDING + 14, cy + 28);

  if (invoiceData.kasir) {
    ctx.fillStyle = COLORS.textMuted;
    ctx.font = `500 11.5px ${FONT_FAMILY}`;
    ctx.fillText(`Kasir: ${invoiceData.kasir}`, PADDING + 14, cy + 48);
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = COLORS.textMuted;
  ctx.font = `500 11.5px ${FONT_FAMILY}`;
  ctx.fillText('Tanggal', LOGICAL_WIDTH - PADDING - 14, cy + 12);
  ctx.fillStyle = COLORS.textSecondary;
  ctx.font = `600 12.5px ${FONT_FAMILY}`;
  ctx.fillText(formatTanggal(invoiceData.tanggal), LOGICAL_WIDTH - PADDING - 14, cy + 29);
  ctx.textAlign = 'left';

  cy += subheaderH + 16;

  // Card penerima
  if (hasRecipInfo) {
    drawRoundedRect(ctx, PADDING, cy, contentW, recipCardH, 8);
    ctx.fillStyle = COLORS.surface;
    ctx.fill();
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    let ry = cy + 14;
    const rx = PADDING + 16;

    ctx.fillStyle = COLORS.textMuted;
    ctx.font = `600 11px ${FONT_FAMILY}`;
    ctx.fillText('KEPADA:', rx, ry);
    ry += 16;

    if (recipNameLines.length) {
      ctx.fillStyle = COLORS.textPrimary;
      ctx.font = `700 14.5px ${FONT_FAMILY}`;
      for (const line of recipNameLines) {
        ctx.fillText(line, rx, ry);
        ry += 20;
      }
      ry += 2;
    }
    if (recipTelpLines.length) {
      ctx.fillStyle = COLORS.textSecondary;
      ctx.font = `500 13px ${FONT_FAMILY}`;
      for (const line of recipTelpLines) {
        ctx.fillText(line, rx, ry);
        ry += 18;
      }
      ry += 2;
    }
    if (recipAddrLines.length) {
      ctx.fillStyle = COLORS.textSecondary;
      ctx.font = `400 13px ${FONT_FAMILY}`;
      for (const line of recipAddrLines) {
        ctx.fillText(line, rx, ry);
        ry += 18;
      }
      ry += 4;
    }
    if (recipKurirLines.length || recipResiLines.length || recipCatatanLines.length) {
      ctx.strokeStyle = COLORS.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(PADDING + contentW - 16, ry);
      ctx.stroke();
      ry += 6;

      if (recipKurirLines.length) {
        ctx.fillStyle = COLORS.textSecondary;
        ctx.font = `500 12.5px ${FONT_FAMILY}`;
        for (const line of recipKurirLines) {
          ctx.fillText(line, rx, ry);
          ry += 17;
        }
        ry += 2;
      }
      if (recipResiLines.length) {
        ctx.fillStyle = COLORS.textSecondary;
        ctx.font = `500 12.5px ${FONT_FAMILY}`;
        for (const line of recipResiLines) {
          ctx.fillText(line, rx, ry);
          ry += 17;
        }
        ry += 2;
      }
      if (recipCatatanLines.length) {
        ctx.fillStyle = COLORS.textMuted;
        ctx.font = `italic 400 12.5px ${FONT_FAMILY}`;
        for (const line of recipCatatanLines) {
          ctx.fillText(line, rx, ry);
          ry += 17;
        }
      }
    }

    cy += recipCardH + 18;
  }

  // Tabel item header
  ctx.fillStyle = COLORS.textMuted;
  ctx.font = `700 11px ${FONT_FAMILY}`;
  ctx.fillText('PRODUK', PADDING, cy);
  ctx.textAlign = 'right';
  ctx.fillText('SUBTOTAL', LOGICAL_WIDTH - PADDING, cy);
  ctx.textAlign = 'left';
  cy += 18;

  ctx.strokeStyle = COLORS.textPrimary;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PADDING, cy);
  ctx.lineTo(LOGICAL_WIDTH - PADDING, cy);
  ctx.stroke();
  cy += 8;

  // Baris item
  measuredItems.forEach((it, idx) => {
    let iy = cy + 6;
    ctx.fillStyle = COLORS.textPrimary;
    ctx.font = `600 13.5px ${FONT_FAMILY}`;
    for (const line of it.nameLines) {
      ctx.fillText(line, PADDING, iy);
      iy += 18;
    }

    ctx.fillStyle = COLORS.textMuted;
    ctx.font = `400 12px ${FONT_FAMILY}`;
    ctx.fillText(it.metaText, PADDING, iy);
    if (it.hasDiskon) {
      iy += 15;
      ctx.fillStyle = COLORS.lunasText;
      ctx.font = `500 11.5px ${FONT_FAMILY}`;
      ctx.fillText(`Diskon: -${formatRupiah(it.diskonItem)}`, PADDING, iy);
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.textPrimary;
    ctx.font = `600 13.5px ${FONT_FAMILY}`;
    ctx.fillText(formatRupiah(it.subtotal), LOGICAL_WIDTH - PADDING, cy + 6);
    ctx.textAlign = 'left';

    cy += it.height;

    if (idx < measuredItems.length - 1) {
      ctx.strokeStyle = COLORS.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PADDING, cy - 2);
      ctx.lineTo(LOGICAL_WIDTH - PADDING, cy - 2);
      ctx.stroke();
    }
  });

  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PADDING, cy);
  ctx.lineTo(LOGICAL_WIDTH - PADDING, cy);
  ctx.stroke();
  cy += 14;

  // Ringkasan
  const summaryStartY = cy;
  const drawSummaryRow = (label, value, color = COLORS.textSecondary) => {
    ctx.fillStyle = COLORS.textMuted;
    ctx.font = `500 13px ${FONT_FAMILY}`;
    ctx.fillText(label, PADDING, cy);
    ctx.textAlign = 'right';
    ctx.fillStyle = color;
    ctx.font = `600 13px ${FONT_FAMILY}`;
    ctx.fillText(value, LOGICAL_WIDTH - PADDING, cy);
    ctx.textAlign = 'left';
  };

  drawSummaryRow('Subtotal Barang', formatRupiah(invoiceData.totalBruto));
  cy += 24;

  if (invoiceData.diskonNota > 0) {
    drawSummaryRow('Diskon Nota', `-${formatRupiah(invoiceData.diskonNota)}`, COLORS.lunasText);
    cy += 22;
  }

  if (showOngkirRow) {
    drawSummaryRow('Ongkir', formatRupiah(invoiceData.ongkir));
    cy += 22;
  }

  ctx.strokeStyle = COLORS.teal;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PADDING, cy + 4);
  ctx.lineTo(LOGICAL_WIDTH - PADDING, cy + 4);
  ctx.stroke();
  cy += 14;

  // TOTAL TAGIHAN
  ctx.fillStyle = COLORS.textPrimary;
  ctx.font = `800 16px ${FONT_FAMILY}`;
  ctx.fillText('TOTAL TAGIHAN', PADDING, cy + 4);
  ctx.textAlign = 'right';
  ctx.fillStyle = COLORS.teal;
  ctx.font = `800 22px ${FONT_FAMILY}`;
  ctx.fillText(formatRupiah(invoiceData.totalNetto), LOGICAL_WIDTH - PADDING, cy);
  ctx.textAlign = 'left';
  const summaryEndY = cy + 28;
  cy += 34 + 22;

  // Footer box (Pembayaran / Rekening Transfer)
  if (isLunas && invoiceData.pembayaran.length > 0) {
    drawRoundedRect(ctx, PADDING, cy, contentW, paymentBoxH, 8);
    ctx.fillStyle = COLORS.lunasBg;
    ctx.fill();
    ctx.strokeStyle = COLORS.lunasBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    let py = cy + 14;
    const px = PADDING + 16;
    ctx.fillStyle = COLORS.lunasText;
    ctx.font = `700 11px ${FONT_FAMILY}`;
    ctx.fillText('PEMBAYARAN DITERIMA', px, py);
    py += 18;

    for (const p of invoiceData.pembayaran) {
      ctx.fillStyle = COLORS.textSecondary;
      ctx.font = `500 13px ${FONT_FAMILY}`;
      ctx.fillText(capitalize(p.metode), px, py);
      ctx.textAlign = 'right';
      ctx.fillStyle = COLORS.textPrimary;
      ctx.font = `600 13px ${FONT_FAMILY}`;
      ctx.fillText(formatRupiah(p.jumlah), PADDING + contentW - 16, py);
      ctx.textAlign = 'left';
      py += 20;
    }

    if (invoiceData.kembalian > 0) {
      ctx.fillStyle = COLORS.textMuted;
      ctx.font = `500 13px ${FONT_FAMILY}`;
      ctx.fillText('Kembalian', px, py);
      ctx.textAlign = 'right';
      ctx.fillStyle = COLORS.textSecondary;
      ctx.font = `600 13px ${FONT_FAMILY}`;
      ctx.fillText(formatRupiah(invoiceData.kembalian), PADDING + contentW - 16, py);
      ctx.textAlign = 'left';
    }

    cy += paymentBoxH + 18;
  } else if (rekeningLines.length > 0) {
    drawRoundedRect(ctx, PADDING, cy, contentW, paymentBoxH, 8);
    ctx.fillStyle = COLORS.pendingBg;
    ctx.fill();
    ctx.strokeStyle = COLORS.pendingBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    let py = cy + 14;
    const px = PADDING + 16;
    ctx.fillStyle = COLORS.pendingText;
    ctx.font = `700 11px ${FONT_FAMILY}`;
    ctx.fillText('TRANSFER KE:', px, py);
    py += 18;

    ctx.fillStyle = COLORS.textPrimary;
    ctx.font = `500 12.5px ${FONT_FAMILY}`;
    for (const line of rekeningLines) {
      ctx.fillText(line, px, py);
      py += 18;
    }

    cy += paymentBoxH + 18;
  }

  // Ucapan penutup
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.textMuted;
  ctx.font = `500 12.5px ${FONT_FAMILY}`;
  ctx.fillText('Terima kasih telah berbelanja!', LOGICAL_WIDTH / 2, cy);
  if (isHeightTruncated) {
    ctx.fillStyle = COLORS.bg;
    const footerY = Math.max(0, Math.floor(MAX_CANVAS_HEIGHT / effectiveScale) - 24);
    ctx.fillRect(0, footerY, LOGICAL_WIDTH, 24);
    ctx.fillStyle = COLORS.textMuted;
    ctx.font = `400 10.5px ${FONT_FAMILY}`;
    ctx.fillText('Catatan: dokumen sangat panjang — sebagian baris mungkin dipotong.', LOGICAL_WIDTH / 2, footerY + 6);
  }
  ctx.textAlign = 'left';

  // Stempel tinta resmi "LUNAS" (HANYA untuk invoice yang sudah lunas)
  if (invoiceData.showLunasStamp === true) {
    const minStampX = PADDING + 95;
    const maxStampX = LOGICAL_WIDTH - PADDING - 95;
    const stampCenterX = Math.max(minStampX, Math.min(maxStampX, 285));
    const minStampY = 62;
    const maxStampY = logicalHeight - 62;
    const stampCenterY = Math.max(minStampY, Math.min(maxStampY, (summaryStartY + summaryEndY) / 2));
    drawLunasStamp(ctx, stampCenterX, stampCenterY, invoiceData.paidAt);
  }

  return canvas;
}

/** Konversi canvas ke Blob PNG. */
export function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== 'function') {
      reject(new Error('Canvas tidak valid'));
      return;
    }
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Gagal membuat gambar PNG'));
    }, 'image/png');
  });
}

/** Salin gambar canvas PNG ke clipboard (dengan penanganan error graceful). */
export async function copyInvoiceImageToClipboard(canvas) {
  try {
    if (!navigator?.clipboard?.write || typeof ClipboardItem === 'undefined') {
      return { ok: false, message: 'Browser tidak mendukung salin gambar ke clipboard' };
    }
    const blob = await canvasToBlob(canvas);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err?.message || 'Gagal menyalin gambar ke clipboard' };
  }
}

/** Unduh gambar canvas sebagai file PNG. */
export async function downloadInvoiceImage(canvas, filename = 'invoice.png') {
  const blob = await canvasToBlob(canvas);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
