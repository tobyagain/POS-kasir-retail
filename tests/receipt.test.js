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
