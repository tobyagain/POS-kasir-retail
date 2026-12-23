// Unit test untuk fitur baru v1.1.0: harga grosir, pesan WA, pencarian pintar produk, dan label kirim 58mm
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeWholesaleTiers,
  resolveHargaProduk,
  formatWholesaleSummary,
} from '../src/core/wholesale.js';
import {
  formatPhoneToWa,
  buildWaOrderMessage,
  buildWaUrl,
} from '../src/core/whatsapp.js';
import {
  matchProductTokens,
  computeTopProductCounts,
  filterAndSortProducts,
} from '../src/core/productSearch.js';
import { buildShippingLabel } from '../src/core/shippingLabel.js';
import { renderESCPOS } from '../src/print/renderESCPOS.js';
import { renderHTML } from '../src/print/renderHTML.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

function decodeEscposLines(bytes) {
  const plain = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x1b) {
      const cmd = bytes[i + 1];
      if (cmd === 0x40) {
        i += 1;
      } else if (cmd === 0x61 || cmd === 0x45) {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (b === 0x1d) {
      const cmd = bytes[i + 1];
      if (cmd === 0x21 || cmd === 0x56) {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    plain.push(b);
  }
  const text = new TextDecoder().decode(new Uint8Array(plain));
  return text.split('\n');
}

describe('wholesale.js — harga grosir bertingkat', () => {
  it('normalizeWholesaleTiers sorts ascending, deduplicates last-wins, and rejects invalid entries', () => {
    assert.deepEqual(normalizeWholesaleTiers(null), []);
    assert.deepEqual(normalizeWholesaleTiers([]), []);

    const tiers = normalizeWholesaleTiers([
      { minQty: 25, harga: 7500 },
      { minQty: 10, harga: 7900 },
      { minQty: 10, harga: 7800 }, // duplicate minQty -> last wins
      { minQty: 1, harga: 8000 }, // invalid minQty < 2
      { minQty: 0, harga: 8000 }, // invalid minQty < 2
      { minQty: -5, harga: 7000 }, // negative minQty
      { minQty: 5, harga: -100 }, // negative harga
      { minQty: 3.5, harga: 7950 }, // non-integer minQty
      { minQty: 5, harga: 7950.5 }, // non-integer harga
      { minQty: 'abc', harga: 7000 },
      null,
      'invalid',
      { minQty: 5, harga: 0 }, // valid free/zero tier
    ]);

    assert.deepEqual(tiers, [
      { minQty: 5, harga: 0 },
      { minQty: 10, harga: 7800 },
      { minQty: 25, harga: 7500 },
    ]);
  });

  it('resolveHargaProduk resolves normal, exact boundary, highest applicable tier, and tier equal to normal', () => {
    const produk = {
      hargaJual: 8000,
      hargaGrosir: [
        { minQty: 10, harga: 7800 },
        { minQty: 25, harga: 7500 },
        { minQty: 5, harga: 8000 }, // equal to normal
      ],
    };

    // Normal price (qty below any tier)
    assert.deepEqual(resolveHargaProduk(produk, 1), {
      harga: 8000,
      isGrosir: false,
      tierMinQty: null,
      hargaNormal: 8000,
    });

    // Tier equal to normal price -> isGrosir false
    assert.deepEqual(resolveHargaProduk(produk, 5), {
      harga: 8000,
      isGrosir: false,
      tierMinQty: null,
      hargaNormal: 8000,
    });

    // Exact tier boundary (qty === 10)
    assert.deepEqual(resolveHargaProduk(produk, 10), {
      harga: 7800,
      isGrosir: true,
      tierMinQty: 10,
      hargaNormal: 8000,
    });

    // Between tiers (qty === 24 -> still tier 10)
    assert.deepEqual(resolveHargaProduk(produk, 24), {
      harga: 7800,
      isGrosir: true,
      tierMinQty: 10,
      hargaNormal: 8000,
    });

    // Highest applicable tier (qty >= 25)
    assert.deepEqual(resolveHargaProduk(produk, 50), {
      harga: 7500,
      isGrosir: true,
      tierMinQty: 25,
      hargaNormal: 8000,
    });
  });

  it('formatWholesaleSummary returns formatted summary or empty string', () => {
    assert.equal(formatWholesaleSummary([]), '');
    assert.equal(formatWholesaleSummary(null), '');
    const summary = formatWholesaleSummary([
      { minQty: 25, harga: 7500 },
      { minQty: 10, harga: 7800 },
    ]);
    assert.equal(summary, `>=10: Rp ${(7800).toLocaleString('id-ID')}, >=25: Rp ${(7500).toLocaleString('id-ID')}`);
  });
});

describe('whatsapp.js — nomor WA, pesan order & URL wa.me', () => {
  it('formatPhoneToWa normalizes 08..., +62..., 62..., 8... and rejects invalid short input', () => {
    assert.equal(formatPhoneToWa('0812-3456-7890'), '6281234567890');
    assert.equal(formatPhoneToWa('+62 812 3456 7890'), '6281234567890');
    assert.equal(formatPhoneToWa('6281234567890'), '6281234567890');
    assert.equal(formatPhoneToWa('81234567890'), '6281234567890');
    assert.equal(formatPhoneToWa('08123'), '');
    assert.equal(formatPhoneToWa(''), '');
    assert.equal(formatPhoneToWa(null), '');
  });

  it('buildWaOrderMessage handles unpaid order with rekening, paid with resi, paid normal, and contains 0 emojis', () => {
    const toko = {
      nama: 'Toko Sumber Rejeki',
      rekening: 'BCA 1234567890 a.n. Budi Santoso',
    };

    const unpaidOrder = {
      noOrder: 'DO-2612-0001',
      tipeOrder: 'delivery',
      statusBayar: 'belum_bayar',
      delivery: {
        nama: 'Siti Rahma',
        telepon: '081234567890',
        alamat: 'Jl. Melati No. 12',
      },
      items: [
        { nama: 'Kopi Robusta 250g', qty: 2, hargaJualSnapshot: 35000, subtotal: 70000 },
      ],
      diskonNota: 5000,
      ongkir: 10000,
      totalNetto: 75000,
    };

    const unpaidMsg = buildWaOrderMessage(unpaidOrder, toko);
    assert.ok(unpaidMsg.includes('*Toko Sumber Rejeki*'));
    assert.ok(unpaidMsg.includes('No. Order: DO-2612-0001'));
    assert.ok(unpaidMsg.includes('Nama: Siti Rahma'));
    assert.ok(unpaidMsg.includes('- 2x Kopi Robusta 250g ='));
    assert.ok(unpaidMsg.includes('Diskon: -Rp '));
    assert.ok(unpaidMsg.includes('Ongkir: Rp '));
    assert.ok(unpaidMsg.includes('Status: *BELUM BAYAR*'));
    assert.ok(unpaidMsg.includes('BCA 1234567890 a.n. Budi Santoso'));
    assert.equal(EMOJI_RE.test(unpaidMsg), false, 'Unpaid WA message must contain 0 emojis');

    const paidWithResiOrder = {
      noStruk: 'TRX-2612-0010',
      tipeOrder: 'delivery',
      statusBayar: 'lunas',
      delivery: {
        nama: 'Siti Rahma',
        alamat: 'Jl. Melati No. 12',
        kurir: 'JNE REG',
        resi: 'JNE99887766',
      },
      items: [{ nama: 'Teh Hijau', qty: 1, hargaJualSnapshot: 25000 }],
      totalNetto: 25000,
    };

    const paidResiMsg = buildWaOrderMessage(paidWithResiOrder, toko);
    assert.ok(paidResiMsg.includes('Status: *LUNAS*'));
    assert.ok(paidResiMsg.includes('Kurir: JNE REG'));
    assert.ok(paidResiMsg.includes('No. Resi: JNE99887766'));
    assert.equal(paidResiMsg.includes('Pembayaran dapat ditransfer'), false);
    assert.equal(EMOJI_RE.test(paidResiMsg), false, 'Paid+resi WA message must contain 0 emojis');

    const paidNormalOrder = {
      noStruk: 'TRX-2612-0011',
      statusBayar: 'lunas',
      items: [{ nama: 'Gula Pasir 1kg', qty: 3, hargaJualSnapshot: 16000 }],
      totalNetto: 48000,
    };

    const paidNormalMsg = buildWaOrderMessage(paidNormalOrder, toko);
    assert.ok(paidNormalMsg.includes('Status: *LUNAS*'));
    assert.ok(paidNormalMsg.includes('Terima kasih telah berbelanja di Toko Sumber Rejeki.'));
    assert.equal(paidNormalMsg.includes('No. Resi:'), false);
    assert.equal(EMOJI_RE.test(paidNormalMsg), false, 'Paid normal WA message must contain 0 emojis');
  });

  it('buildWaUrl builds wa.me URL with and without valid phone', () => {
    const withPhone = buildWaUrl('08123456789', 'Halo pesanan siap');
    assert.equal(withPhone, 'https://wa.me/628123456789?text=Halo%20pesanan%20siap');

    const withoutPhone = buildWaUrl('123', 'Halo pesanan siap');
    assert.equal(withoutPhone, 'https://wa.me/?text=Halo%20pesanan%20siap');
  });
});

describe('productSearch.js — pencarian pintar & ranking produk', () => {
  const products = [
    { id: 'p1', nama: 'Indomie Goreng Spesial', barcode: '899001', kategori: 'Mie Instan', stok: 20, aktif: true },
    { id: 'p2', nama: 'Mie Sedaap Goreng', barcode: '899002', kategori: 'Mie Instan', stok: 0, aktif: true },
    { id: 'p3', nama: 'Beras Pandan Wangi 5kg', barcode: '899003', kategori: 'Sembako', stok: 10, aktif: true },
    { id: 'p4', nama: 'Produk Lama Nonaktif', barcode: '899004', kategori: 'Sembako', stok: 5, aktif: false },
    { id: 'p5', nama: '899003 Voucher Spesial', barcode: '111222', kategori: 'Lainnya', stok: 3, aktif: true },
  ];

  it('matchProductTokens matches multi-token any order, barcode, and kategori', () => {
    assert.equal(matchProductTokens(products[0], ''), true);
    assert.equal(matchProductTokens(products[0], 'spesial indomie'), true);
    assert.equal(matchProductTokens(products[0], 'goreng instan'), true);
    assert.equal(matchProductTokens(products[0], '899001'), true);
    assert.equal(matchProductTokens(products[0], 'indomie rebus'), false);
  });

  it('computeTopProductCounts aggregates non-void sales within limitDays and ignores void & expired sales', () => {
    const now = Date.UTC(2026, 11, 23, 12, 0, 0);
    const day = 86400000;
    const sales = [
      {
        tanggal: now - 2 * day,
        void: false,
        items: [
          { produkId: 'p1', qty: 3 },
          { produkId: 'p3', qty: 1 },
        ],
      },
      {
        tanggal: now - 10 * day,
        void: false,
        items: [{ produkId: 'p1', qty: 4 }],
      },
      {
        tanggal: now - 1 * day,
        void: true, // must ignore void
        items: [{ produkId: 'p3', qty: 99 }],
      },
      {
        tanggal: now - 45 * day, // expired (> 30 days)
        void: false,
        items: [{ produkId: 'p2', qty: 50 }],
      },
    ];

    const counts = computeTopProductCounts(sales, 30, now);
    assert.equal(counts.get('p1'), 7);
    assert.equal(counts.get('p3'), 1);
    assert.equal(counts.get('p2'), undefined);
  });

  it('filterAndSortProducts respects exact barcode priority, az vs terlaris, hideZeroStock, and inactive exclusion', () => {
    // Inactive product excluded
    const allActive = filterAndSortProducts(products, { sortMode: 'az' });
    assert.equal(allActive.some((p) => p.id === 'p4'), false);

    // hideZeroStock excludes p2 (stok 0)
    const inStock = filterAndSortProducts(products, { hideZeroStock: true, sortMode: 'az' });
    assert.equal(inStock.some((p) => p.id === 'p2'), false);
    assert.equal(inStock.some((p) => p.id === 'p1'), true);

    // Exact barcode match wins over startsWith nama match ("899003 Voucher Spesial")
    const barcodeSearch = filterAndSortProducts(products, { query: '899003', sortMode: 'az' });
    assert.equal(barcodeSearch[0].id, 'p3');
    assert.equal(barcodeSearch[1].id, 'p5');

    // sortMode: 'terlaris' vs 'az'
    const counts = new Map([
      ['p3', 2],
      ['p1', 15],
      ['p5', 8],
    ]);
    const byTerlaris = filterAndSortProducts(products, {
      hideZeroStock: true,
      sortMode: 'terlaris',
      salesCountMap: counts,
    });
    assert.deepEqual(
      byTerlaris.map((p) => p.id),
      ['p1', 'p5', 'p3']
    );

    const byAz = filterAndSortProducts(products, {
      hideZeroStock: true,
      sortMode: 'az',
      salesCountMap: counts,
    });
    assert.deepEqual(
      byAz.map((p) => p.id),
      ['p5', 'p3', 'p1']
    );
  });
});

describe('shippingLabel.js — label pengiriman 58mm tanpa harga', () => {
  it('buildShippingLabel includes recipient, sender, courier, items, status, hides prices, and fits <=32 chars in 58mm ESC/POS', () => {
    const order = {
      noOrder: 'DO-2612-0042',
      statusBayar: 'lunas',
      totalBruto: 145000,
      totalNetto: 160000,
      ongkir: 15000,
      delivery: {
        nama: 'Budi Hartono Santoso Wijaya Kusuma',
        telepon: '081234567890',
        alamat: 'Jl. Raya Kebayoran Baru Nomor 128B RT 004 RW 005 Jakarta Selatan 12150',
        kurir: 'J&T Express Reguler',
        resi: 'JT123456789012',
        catatan: 'Titip di pos satpam apabila rumah kosong ya pak',
      },
      items: [
        {
          nama: 'Minyak Goreng Kemasan Premium 2 Liter',
          qty: 2,
          hargaJualSnapshot: 38500,
          subtotal: 77000,
        },
        {
          nama: 'Beras Setra Ramos 5kg',
          qty: 1,
          hargaJualSnapshot: 68000,
          subtotal: 68000,
        },
      ],
    };

    const toko = {
      nama: 'Toko Sembako Makmur Jaya Sentosa',
      telp: '081199887766',
    };

    const doc = buildShippingLabel(order, toko);
    const fullText = doc.map((line) => line.content || '').join('\n');

    assert.ok(fullText.includes('LABEL PENGIRIMAN'));
    assert.ok(fullText.includes('Kurir: J&T Express Reguler'));
    assert.ok(fullText.includes('No: DO-2612-0042'));
    assert.ok(fullText.includes('Resi: JT123456789012'));
    assert.ok(fullText.includes('Budi Hartono Santoso Wijaya Kusuma'));
    assert.ok(fullText.includes('Toko Sembako Makmur Jaya Sentosa'));
    assert.ok(fullText.includes('ISI PAKET (3 pcs):'));
    assert.ok(fullText.includes('- 2x Minyak Goreng Kemasan Premium 2 Liter'));
    assert.ok(fullText.includes('- 1x Beras Setra Ramos 5kg'));
    assert.ok(fullText.includes('STATUS: LUNAS'));

    // Strictly hides all item prices, subtotals, ongkir, and totals
    for (const forbidden of ['Rp', '38.500', '38500', '77.000', '77000', '68.000', '68000', '160.000', '160000', '15.000', '15000']) {
      assert.equal(fullText.includes(forbidden), false, `Shipping label must not expose price/total token "${forbidden}"`);
    }

    // Unpaid status check
    const unpaidDoc = buildShippingLabel({ ...order, statusBayar: 'belum_bayar' }, toko);
    assert.ok(unpaidDoc.some((l) => l.content === 'STATUS: BELUM BAYAR'));

    // Render to 58mm ESC/POS and verify EVERY decoded text line <= 32 chars
    const escposBytes = renderESCPOS(doc, '58');
    assert.ok(escposBytes instanceof Uint8Array);
    assert.ok(escposBytes.length > 0);

    const decodedLines = decodeEscposLines(escposBytes);
    assert.ok(decodedLines.length > 5);
    for (const line of decodedLines) {
      assert.ok(
        line.length <= 32,
        `ESC/POS 58mm line exceeds 32 chars (${line.length}): "${line}"`
      );
    }
  });
});

describe('renderHTML.js — alignment allowlist hardening', () => {
  it('allows left/center/right and falls back invalid line.align to left', () => {
    const html = renderHTML([
      { type: 'text', align: 'center', content: 'TENGAH' },
      { type: 'text', align: 'right', content: 'KANAN' },
      { type: 'text', align: 'left', content: 'KIRI' },
      { type: 'text', align: 'center" onclick="alert(1)', content: 'SERANG' },
    ], '58');

    assert.ok(html.includes('<div class="center">TENGAH</div>'));
    assert.ok(html.includes('<div class="right">KANAN</div>'));
    assert.ok(html.includes('<div class="left">KIRI</div>'));
    assert.ok(html.includes('<div class="left">SERANG</div>'));
    assert.equal(html.includes('onclick='), false);
  });
});
