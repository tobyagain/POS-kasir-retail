// renderHTML.js — render dokumen struk ke HTML untuk window.print()
// Mendukung 58mm (32 karakter) dan 80mm (48 karakter)

const ALIGN_ALLOWLIST = ['left', 'center', 'right'];

export function renderHTML(receiptDoc, width = '58') {
  const charWidth = width === '80' ? 48 : 32;
  const paperWidth = width === '80' ? '80mm' : '58mm';

  let html = '<div class="receipt">';

  receiptDoc.forEach(line => {
    if (line.type === 'separator') {
      html += '<div class="separator"></div>';
    } else if (line.type === 'text') {
      const trimmedLen = String(line.content || '').trim().length;
      const isLargeFit = line.size === 'large' && width !== '80' && trimmedLen > 16;
      const align = ALIGN_ALLOWLIST.includes(line.align) ? line.align : 'left';
      const cls = [
        align,
        line.size === 'large' ? 'large' : '',
        isLargeFit ? 'large-fit' : '',
        isLargeFit && trimmedLen <= 24 ? 'nowrap' : '',
        line.bold ? 'bold' : ''
      ].filter(Boolean).join(' ');
      html += `<div class="${cls}">${escapeHtml(line.content)}</div>`;
    } else if (line.type === 'row') {
      const left = escapeHtml(line.left);
      const right = escapeHtml(line.right);
      const cls = line.bold ? 'bold' : '';
      html += `<div class="row ${cls}"><span>${left}</span><span>${right}</span></div>`;
    } else if (line.type === 'item') {
      const nama = truncate(line.nama, charWidth - 2);
      html += `<div class="item-nama">${escapeHtml(nama)}</div>`;
      const qtyLine = `  ${line.qty} x ${formatRupiah(line.harga)}`;
      const subtotal = formatRupiah(line.subtotal);
      html += `<div class="row"><span>${qtyLine}</span><span>${subtotal}</span></div>`;
    }
  });

  html += '</div>';

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Struk</title>
  <style>
    @page {
      size: ${paperWidth === '80mm' ? '72mm' : '48mm'} auto;
      margin: 0;
    }
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }
    body {
      font: 600 12px/1.45 Arial, Helvetica, sans-serif;
      color: #000;
      background: #fff;
      padding: 1mm 2mm 6mm;
      overflow-wrap: break-word;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .receipt > div {
      margin: 2px 0;
    }
    .center { text-align: center; }
    .large { 
      font-size: 15px;
      font-weight: 700;
      margin: 3px 0;
    }
    .large-fit {
      font-size: 13px;
      letter-spacing: -0.015em;
      line-height: 1.25;
    }
    .nowrap {
      white-space: nowrap;
    }
    .bold { font-weight: 700; }
    .separator {
      border-top: 1px dashed #000;
      margin: 4px 0;
    }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 6px;
    }
    @media print {
      body { margin: 0; padding: 1mm 2mm 6mm; }
    }
  </style>
</head>
<body>
  ${html}
</body>
</html>
  `.trim();
}

function formatRupiah(n) {
  return 'Rp ' + n.toLocaleString('id-ID');
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncate(str, maxLen) {
  return str.length > maxLen ? str.slice(0, maxLen - 3) + '...' : str;
}
