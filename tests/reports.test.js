import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  labaKotor,
  labaBersih,
  produkTerlaris,
  stokMenipis,
  omzetPerMetode,
  alokasiPembayaranNetto,
  totalHpp,
  totalDiskonPenjualan,
  rincianProdukTerjual,
  rekapHarian,
  rincianTransaksi,
  buildLaporanCSV
} from '../src/core/reports.js';

const sales = [
  { void:false, diskonNota:0, items:[
    { qty:2, hargaJualSnapshot:3500, hppSnapshot:2800, diskonItem:0, subtotal:7000 },
  ], pembayaran:[{metode:'tunai',jumlah:7000}] },
  { void:true, diskonNota:0, items:[
    { qty:5, hargaJualSnapshot:9999, hppSnapshot:0, diskonItem:0, subtotal:49995 },
  ], pembayaran:[] },
];

test('omzet per metode tidak menghitung kembalian sebagai omzet', () => {
  assert.deepEqual(omzetPerMetode([
    { void: false, totalNetto: 7000, pembayaran: [{ metode: 'tunai', jumlah: 10000 }] }
  ]), { tunai: 7000 });
});

test('alokasi pembayaran netto memotong kembalian hanya dari komponen tunai', () => {
  assert.deepEqual(alokasiPembayaranNetto({ totalNetto: 10000, pembayaran: [
    { metode: 'tunai', jumlah: 7000 }, { metode: 'qris', jumlah: 5000 }
  ]}), [
    { metode: 'tunai', jumlah: 5000 }, { metode: 'qris', jumlah: 5000 }
  ]);
  // Kasus QRIS 60k + Tunai 50k pada tagihan 100k -> QRIS tetap 60k, Tunai 40k
  assert.deepEqual(alokasiPembayaranNetto({ totalNetto: 100000, pembayaran: [
    { metode: 'qris', jumlah: 60000 }, { metode: 'tunai', jumlah: 50000 }
  ]}), [
    { metode: 'qris', jumlah: 60000 }, { metode: 'tunai', jumlah: 40000 }
  ]);
});
test('laba kotor pakai snapshot & exclude void', () => {
  assert.equal(labaKotor(sales), 1400);
});

test('laba kotor: diskon item & nota mengurangi (proporsional)', () => {
  const s = [{ void:false, diskonNota:500, items:[
    { qty:1, hargaJualSnapshot:5000, hppSnapshot:3000, diskonItem:200, subtotal:5000 },
  ]}];
  assert.equal(labaKotor(s), 1300);
});

test('laba kotor: alokasi diskon nota selalu habis tepat', () => {
  const s = [{ void: false, diskonNota: 1, items: [
    { qty: 1, hargaJualSnapshot: 300, hppSnapshot: 0, diskonItem: 0, subtotal: 300 },
    { qty: 1, hargaJualSnapshot: 300, hppSnapshot: 0, diskonItem: 0, subtotal: 300 },
    { qty: 1, hargaJualSnapshot: 300, hppSnapshot: 0, diskonItem: 0, subtotal: 300 },
  ] }];
  assert.equal(labaKotor(s), 899);
});
test('laba bersih: hanya operasional dikurangi (prive/beli_stok tidak)', () => {
  const cf = [
    { jenis:'keluar', kategori:'operasional', nominal:400 },
    { jenis:'keluar', kategori:'prive', nominal:1000 },
    { jenis:'keluar', kategori:'beli_stok', nominal:5000 },
  ];
  assert.equal(labaBersih(sales, cf), 1000);
});

test('produk terlaris mengembalikan field yang dipakai UI', () => {
  const result = produkTerlaris([{
    void: false,
    items: [{ produkId: 'p1', nama: 'Bambu', qty: 5, subtotal: 25000 }]
  }]);
  assert.deepEqual(result[0], {
    produkId: 'p1', nama: 'Bambu', totalQty: 5, totalOmzet: 25000
  });
});

test('stok menipis', () => {
  const prods = [
    { nama:'A', stok:5, stokMin:10, aktif:true },
    { nama:'B', stok:20, stokMin:10, aktif:true },
    { nama:'C', stok:0, stokMin:0, aktif:true },
    { nama:'D', stok:1, stokMin:10, aktif:false },
  ];
  assert.deepEqual(stokMenipis(prods).map(p=>p.nama), ['A','C']);
});

test('buildLaporanCSV menghasilkan CSV delimiter ; dan melindungi formula injection', () => {
  const csv = buildLaporanCSV({
    dariLabel: '2026-12-01',
    sampaiLabel: '2026-12-14',
    laporan: {
      totalTransaksi: 2,
      omzet: 50000,
      labaKotor: 15000,
      biayaOperasional: 5000,
      labaBersih: 10000,
      perMetode: { tunai: 30000, qris: 20000 }
    },
    produkTerlaris: [
      { nama: '=SUM(A1)', totalQty: 3, totalOmzet: 30000 },
      { nama: 'Kopi; Spesial', totalQty: 2, totalOmzet: 20000 }
    ]
  });
  assert.match(csv, /Periode;2026-12-01 s\.d\. 2026-12-14/);
  assert.match(csv, /Total HPP \(Modal\);35000/);
  assert.match(csv, /Laba Bersih;10000/);
  assert.match(csv, /'=SUM\(A1\);3;30000/);
  assert.match(csv, /"Kopi; Spesial";2;20000/);
});

test('totalHpp & totalDiskonPenjualan pakai snapshot dan exclude void', () => {
  const s = [
    {
      void: false,
      diskonNota: 500,
      items: [
        { produkId: 'p1', nama: 'A', qty: 2, hargaJualSnapshot: 3000, hppSnapshot: 2000, diskonItem: 200, subtotal: 5800 }
      ]
    },
    {
      void: true,
      diskonNota: 999,
      items: [
        { produkId: 'p2', nama: 'B', qty: 5, hargaJualSnapshot: 1000, hppSnapshot: 900, diskonItem: 0, subtotal: 5000 }
      ]
    }
  ];
  assert.equal(totalHpp(s), 4000);
  assert.equal(totalDiskonPenjualan(s), 700);
});

test('rincianProdukTerjual menghitung HPP, omzet netto, dan total laba cocok dengan labaKotor', () => {
  const s = [
    {
      void: false,
      diskonNota: 100,
      totalNetto: 8900,
      items: [
        { produkId: 'p1', nama: 'Plastik A', qty: 2, hargaJualSnapshot: 3000, hppSnapshot: 2000, diskonItem: 0, subtotal: 6000 },
        { produkId: 'p2', nama: 'Plastik B', qty: 1, hargaJualSnapshot: 3000, hppSnapshot: 2500, diskonItem: 0, subtotal: 3000 }
      ]
    },
    {
      void: false,
      diskonNota: 0,
      totalNetto: 6000,
      items: [
        { produkId: 'p1', nama: 'Plastik A', qty: 2, hargaJualSnapshot: 3000, hppSnapshot: 2100, diskonItem: 0, subtotal: 6000 }
      ]
    }
  ];
  const rows = rincianProdukTerjual(s);
  assert.equal(rows.length, 2);
  const p1 = rows.find(r => r.produkId === 'p1');
  assert.equal(p1.totalQty, 4);
  assert.equal(p1.totalHpp, 2 * 2000 + 2 * 2100);
  const sumLaba = rows.reduce((sum, r) => sum + r.totalLaba, 0);
  const sumOmzet = rows.reduce((sum, r) => sum + r.totalOmzet, 0);
  assert.equal(sumLaba, labaKotor(s));
  assert.equal(sumOmzet, 14900);
});

test('rekapHarian mengelompokkan penjualan, HPP, dan operasional per tanggal', () => {
  const day1 = new Date(2026, 11, 1, 10, 0).getTime();
  const day2 = new Date(2026, 11, 2, 11, 0).getTime();
  const s = [
    { void: false, tanggal: day1, diskonNota: 0, totalNetto: 10000, items: [{ produkId: 'p1', nama: 'A', qty: 2, hargaJualSnapshot: 5000, hppSnapshot: 3500, diskonItem: 0, subtotal: 10000 }] },
    { void: false, tanggal: day2, diskonNota: 0, totalNetto: 6000, items: [{ produkId: 'p1', nama: 'A', qty: 1, hargaJualSnapshot: 6000, hppSnapshot: 4000, diskonItem: 0, subtotal: 6000 }] }
  ];
  const cf = [
    { tanggal: day2, jenis: 'keluar', kategori: 'operasional', nominal: 1500 },
    { tanggal: day1, jenis: 'keluar', kategori: 'prive', nominal: 50000 }
  ];
  const harian = rekapHarian(s, cf);
  assert.equal(harian.length, 2);
  assert.deepEqual(harian[0], {
    tanggal: '2026-12-01',
    totalTransaksi: 1,
    totalQty: 2,
    omzet: 10000,
    hpp: 7000,
    labaKotor: 3000,
    biayaOperasional: 0,
    labaBersih: 3000
  });
  assert.deepEqual(harian[1], {
    tanggal: '2026-12-02',
    totalTransaksi: 1,
    totalQty: 1,
    omzet: 6000,
    hpp: 4000,
    labaKotor: 2000,
    biayaOperasional: 1500,
    labaBersih: 500
  });
});

test('rincianTransaksi menyertakan HPP, laba, dan exclude void', () => {
  const t1 = new Date(2026, 11, 1, 9, 0).getTime();
  const t2 = new Date(2026, 11, 1, 10, 0).getTime();
  const s = [
    { id: 's1', noStruk: 'TRX-1', tanggal: t1, kasir: 'Toby', void: false, diskonNota: 0, totalNetto: 7000, pembayaran: [{ metode: 'tunai', jumlah: 10000 }], items: [{ qty: 2, hargaJualSnapshot: 3500, hppSnapshot: 2500, diskonItem: 0, subtotal: 7000 }] },
    { id: 's2', noStruk: 'TRX-2', tanggal: t2, kasir: 'Toby', void: true, diskonNota: 0, totalNetto: 5000, pembayaran: [{ metode: 'qris', jumlah: 5000 }], items: [{ qty: 1, hargaJualSnapshot: 5000, hppSnapshot: 3000, diskonItem: 0, subtotal: 5000 }] }
  ];
  const list = rincianTransaksi(s);
  assert.equal(list.length, 1);
  assert.equal(list[0].hpp, 5000);
  assert.equal(list[0].labaKotor, 2000);
  assert.equal(list[0].metode, 'tunai');
});

test('buildLaporanCSV menyertakan Rekap Harian dan Rincian Produk Terjual ketika tersedia', () => {
  const csv = buildLaporanCSV({
    dariLabel: '2026-12-01',
    sampaiLabel: '2026-12-13',
    laporan: {
      totalTransaksi: 24,
      totalQty: 68,
      omzet: 726000,
      totalHpp: 585740,
      labaKotor: 140260,
      biayaOperasional: 18000,
      labaBersih: 122260,
      perMetode: { tunai: 694000, qris: 32000 }
    },
    rekapHarian: [
      { tanggal: '2026-12-01', totalTransaksi: 2, totalQty: 11, omzet: 31500, hpp: 17350, labaKotor: 14150, biayaOperasional: 0, labaBersih: 14150 }
    ],
    rincianProduk: [
      { nama: 'Apollo Biru BSR', totalQty: 1, totalOmzet: 11500, totalHpp: 9250, totalLaba: 2250 }
    ]
  });
  assert.match(csv, /Total HPP \(Modal\);585740/);
  assert.match(csv, /Rekap Harian;Transaksi;Qty;Omzet;HPP \(Modal\);Laba Kotor;Operasional;Laba Bersih/);
  assert.match(csv, /Rincian Produk Terjual;Qty Terjual;Omzet;HPP \(Modal\);Laba Kotor;Margin \(%\)/);
  assert.match(csv, /Apollo Biru BSR;1;11500;9250;2250/);
});
