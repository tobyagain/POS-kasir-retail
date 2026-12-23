import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReceipt } from '../src/core/receipt.js';
import { renderHTML } from '../src/print/renderHTML.js';
import { renderESCPOS } from '../src/print/renderESCPOS.js';

const sampleSale = {
  noStruk: 'TRX-2612-0001',
  tanggal: 1734150000000,
  kasir: 'Toby',
  items: [
    { nama: 'Indomie Goreng <Spesial>', qty: 2, hargaJualSnapshot: 3500, diskonItem: 500, subtotal: 6500 }
  ],
  totalBruto: 6500,
  diskonNota: 500,
  totalNetto: 6000,
  pembayaran: [
    { metode: 'tunai', jumlah: 10000 }
  ],
  kembalian: 4000
};

test('buildReceipt menyusun dokumen struk netral dengan fallback toko', () => {
  const doc = buildReceipt(sampleSale, null);
  assert.equal(doc[0].type, 'text');
  assert.equal(doc[0].content, 'Toko Saya');
  assert.ok(doc.some(l => l.type === 'text' && l.content === 'No: TRX-2612-0001'));
  assert.ok(doc.some(l => l.type === 'row' && l.left === 'TOTAL'));
  assert.ok(doc.some(l => l.type === 'row' && l.left === 'Kembalian'));
});

test('renderHTML mendukung lebar 58mm & 80mm serta meng-escape HTML', () => {
  const doc = buildReceipt(sampleSale, { nama: 'Toko <Maju>', alamat: 'Jl. Merdeka', telp: '0812' });
  const html58 = renderHTML(doc, '58');
  const html80 = renderHTML(doc, '80');

  assert.match(html58, /size:\s*48mm auto/);
  assert.match(html80, /size:\s*72mm auto/);
  assert.match(html58, /Toko &lt;Maju&gt;/);
  assert.ok(!html58.includes('<Spesial>'));
});

test('renderESCPOS menghasilkan Uint8Array untuk 58mm & 80mm', () => {
  const doc = buildReceipt(sampleSale, { nama: 'Toko Maju' });
  const bytes58 = renderESCPOS(doc, '58');
  const bytes80 = renderESCPOS(doc, '80');
  assert.ok(bytes58 instanceof Uint8Array);
  assert.ok(bytes80 instanceof Uint8Array);
  assert.ok(bytes80.length > bytes58.length);
});

function hasByteSequence(haystack, needle) {
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

test('renderESCPOS 58mm: nama pendek pakai GS ! 0x11 (2x width & height)', () => {
  const doc = buildReceipt(sampleSale, { nama: 'Toko Maju' });
  const bytes = renderESCPOS(doc, '58');
  assert.ok(hasByteSequence(bytes, [0x1D, 0x21, 0x11]));
  const decoded = new TextDecoder().decode(bytes);
  assert.ok(decoded.includes('Toko Maju\n'));
});

test('renderESCPOS 58mm: Toko Plastik Dahlia pakai GS ! 0x01 + bold dan utuh 1 baris', () => {
  const doc = buildReceipt(sampleSale, { nama: 'Toko Plastik Dahlia' });
  const bytes = renderESCPOS(doc, '58');
  assert.ok(hasByteSequence(bytes, [0x1D, 0x21, 0x01]));
  assert.ok(hasByteSequence(bytes, [0x1B, 0x45, 0x01]));
  const decoded = new TextDecoder().decode(bytes);
  assert.ok(decoded.includes('Toko Plastik Dahlia\n'));
});

test('renderESCPOS 58mm: teks sangat panjang membungkus pada batas kata', () => {
  const longName = 'Toko Serba Ada Cahaya Nusantara Sejahtera';
  const doc = buildReceipt(sampleSale, { nama: longName });
  const bytes = renderESCPOS(doc, '58');
  const decoded = new TextDecoder().decode(bytes);
  assert.ok(decoded.includes('Toko Serba Ada Cahaya Nusantara\nSejahtera\n'));
});

test('renderHTML 58mm: Toko Plastik Dahlia memakai large-fit, nowrap, dan overflow-wrap break-word', () => {
  const doc = buildReceipt(sampleSale, { nama: 'Toko Plastik Dahlia' });
  const html58 = renderHTML(doc, '58');
  assert.match(html58, /class="center large large-fit nowrap">Toko Plastik Dahlia<\/div>/);
  assert.match(html58, /overflow-wrap:\s*break-word;/);
});

test('renderESCPOS 58mm: row left+right melebihi 32 karakter dipotong tanpa menimpa right', () => {
  const doc = [{ type: 'row', left: 'Total Barang Sangat Panjang Sekali Nama', right: 'Rp 1.234.567' }];
  const bytes = renderESCPOS(doc, '58');
  const text = new TextDecoder().decode(bytes);
  // Ambil baris isi saja (abaikan byte kontrol ESC/POS yang menempel di awal baris)
  const lines = text.split('\n').map(l => l.match(/Total.*Rp 1\.234\.567/)?.[0]).filter(Boolean);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].length <= 32, 'baris tidak boleh melebihi 32 karakter');
  assert.ok(lines[0].endsWith('Rp 1.234.567'), 'nilai right harus utuh');
  assert.ok(lines[0].startsWith('Total'), 'left tetap terbaca (dipotong dengan ...)');
});
