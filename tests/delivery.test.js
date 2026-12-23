import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hitungTotalTagihan, validateDeliveryInput, resolveCheckoutPayments, hitungSaranUangTunai } from '../src/core/checkout.js';
import {
  listPelanggan,
  cariPelanggan,
  upsertPelanggan,
  importPelangganBulk,
  invalidateCustomerCache
} from '../src/services/customerService.js';
import { buildReceipt } from '../src/core/receipt.js';
import {
  labaKotor,
  totalOngkir,
  omzetBarang,
  ringkasanDelivery,
  omzetPerMetode
} from '../src/core/reports.js';
import { totalTunaiPenjualan, hitungKasSistem, ringkasanPerMetode } from '../src/core/shift.js';
import { buildInvoiceData } from '../src/print/renderInvoiceImage.js';
import { parseImportPelanggan } from '../src/core/importPelanggan.js';

const TOKO = {
  nama: 'Toko Maju Jaya',
  alamat: 'Jl. Merdeka No. 1',
  telp: '08123456789',
  rekening: 'BCA 1234567890 a.n. Toko Maju Jaya'
};

// --- checkout.js ---

test('hitungTotalTagihan menghitung (subtotal - diskon) + ongkir dan clamp min 0 sebelum ongkir', () => {
  assert.equal(hitungTotalTagihan(50000, 0, 0), 50000);
  assert.equal(hitungTotalTagihan(50000, 5000, 12000), 57000);
  assert.equal(hitungTotalTagihan(10000, 20000, 15000), 15000);
  assert.equal(hitungTotalTagihan(10000), 10000);
});

test('hitungSaranUangTunai mengembalikan hingga 3 pecahan pintar di atas total', () => {
  assert.deepEqual(hitungSaranUangTunai(0), []);
  assert.deepEqual(hitungSaranUangTunai(-5000), []);
  assert.deepEqual(hitungSaranUangTunai(NaN), []);
  assert.deepEqual(hitungSaranUangTunai(8500), [9000, 10000, 20000]);
  assert.deepEqual(hitungSaranUangTunai(13500), [15000, 20000, 50000]);
  assert.deepEqual(hitungSaranUangTunai(45000), [50000, 60000, 100000]);
  assert.deepEqual(hitungSaranUangTunai(75000), [80000, 100000, 200000]);
  assert.deepEqual(hitungSaranUangTunai(135000), [140000, 150000, 200000]);
  assert.deepEqual(hitungSaranUangTunai(520000), [550000, 600000]);
  // Semua saran harus strictly > total dan terurut naik
  for (const total of [1000, 3500, 9000, 10000, 27500, 100000, 250000, 500000]) {
    const saran = hitungSaranUangTunai(total);
    assert.ok(saran.length >= 1 && saran.length <= 3);
    for (let i = 0; i < saran.length; i++) {
      assert.ok(saran[i] > total);
      if (i > 0) assert.ok(saran[i] > saran[i - 1]);
    }
  }
});

test('validateDeliveryInput memvalidasi object, nama, alamat, dan ongkir integer >= 0', () => {
  assert.equal(validateDeliveryInput(null).ok, false);
  assert.equal(validateDeliveryInput({ nama: '  ', alamat: 'Jl. A' }).reason, 'nama-kosong');
  assert.equal(validateDeliveryInput({ nama: 'Budi', alamat: '   ' }).reason, 'alamat-kosong');
  assert.equal(validateDeliveryInput({ nama: 'Budi', alamat: 'Jl. A', ongkir: -1000 }).reason, 'ongkir-invalid');
  assert.equal(validateDeliveryInput({ nama: 'Budi', alamat: 'Jl. A', ongkir: 1000.5 }).reason, 'ongkir-invalid');
  assert.equal(validateDeliveryInput({ nama: 'Budi', alamat: 'Jl. A', ongkir: 'abc' }).reason, 'ongkir-invalid');

  assert.deepEqual(validateDeliveryInput({ nama: 'Budi', alamat: 'Jl. A' }), { ok: true });
  assert.deepEqual(validateDeliveryInput({ nama: 'Budi', alamat: 'Jl. A', ongkir: 0 }), { ok: true });
  assert.deepEqual(validateDeliveryInput({ nama: 'Budi', alamat: 'Jl. A', ongkir: 15000 }), { ok: true });
});

// --- receipt.js ---

test('buildReceipt walk-in tidak menampilkan info delivery maupun baris ongkir', () => {
  const walkin = {
    noStruk: 'TRX-2612-0001',
    tanggal: 1766457600000,
    kasir: 'Toby',
    items: [{ nama: 'Indomie Goreng', qty: 2, hargaJualSnapshot: 3500, diskonItem: 0, subtotal: 7000 }],
    totalBruto: 7000,
    diskonNota: 0,
    ongkir: 0,
    totalNetto: 7000,
    pembayaran: [{ metode: 'tunai', jumlah: 10000 }],
    kembalian: 3000
  };

  const doc = buildReceipt(walkin, TOKO);
  assert.equal(doc.some(l => l.content?.includes('DELIVERY')), false);
  assert.equal(doc.some(l => l.content?.includes('Pelanggan:')), false);
  assert.equal(doc.some(l => l.left === 'Ongkir'), false);

  const kasirIdx = doc.findIndex(l => l.content === 'Kasir: Toby');
  assert.equal(doc[kasirIdx + 1].type, 'separator');
  const totalIdx = doc.findIndex(l => l.left === 'TOTAL');
  assert.equal(doc[totalIdx - 1].left, 'Subtotal');
  assert.equal(doc[totalIdx].right, 'Rp 7.000');
});

test('buildReceipt delivery menampilkan detail lengkap dan baris ongkir sebelum TOTAL', () => {
  const deliverySale = {
    noStruk: 'TRX-2612-0002',
    tanggal: 1766457600000,
    kasir: 'Sari',
    tipeOrder: 'delivery',
    delivery: {
      nama: 'Budi Santoso',
      telepon: '081111222333',
      alamat: 'Jl. Melati No. 5',
      kurir: 'JNE REG',
      resi: 'JNE123456',
      catatan: 'Titip satpam'
    },
    items: [{ nama: 'Beras 5kg', qty: 1, hargaJualSnapshot: 70000, diskonItem: 0, subtotal: 70000 }],
    totalBruto: 70000,
    diskonNota: 5000,
    ongkir: 15000,
    totalNetto: 80000,
    pembayaran: [{ metode: 'transfer', jumlah: 80000 }],
    kembalian: 0
  };

  const doc = buildReceipt(deliverySale, TOKO);
  const kasirIdx = doc.findIndex(l => l.content === 'Kasir: Sari');
  assert.equal(doc[kasirIdx + 1].content, 'Tipe: DELIVERY');
  assert.equal(doc[kasirIdx + 2].content, 'Kurir: JNE REG');
  assert.equal(doc[kasirIdx + 3].content, 'Pelanggan: Budi Santoso');
  assert.equal(doc[kasirIdx + 4].content, 'HP: 081111222333');
  assert.equal(doc[kasirIdx + 5].content, 'Alamat: Jl. Melati No. 5');
  assert.equal(doc[kasirIdx + 6].content, 'Resi: JNE123456');
  assert.equal(doc[kasirIdx + 7].content, 'Catatan: Titip satpam');
  assert.equal(doc[kasirIdx + 8].type, 'separator');

  const totalIdx = doc.findIndex(l => l.left === 'TOTAL');
  assert.equal(doc[totalIdx - 1].left, 'Ongkir');
  assert.equal(doc[totalIdx - 1].right, 'Rp 15.000');
  assert.equal(doc[totalIdx].right, 'Rp 80.000');
});

test('buildReceipt delivery menyembunyikan field opsional yang kosong dan ongkir 0', () => {
  const sale = {
    noStruk: 'TRX-2612-0003',
    tanggal: 1766457600000,
    kasir: 'Sari',
    tipeOrder: 'delivery',
    delivery: { nama: 'Ani', alamat: 'Jl. Kenanga 2' },
    items: [{ nama: 'Gula 1kg', qty: 1, hargaJualSnapshot: 16000, diskonItem: 0, subtotal: 16000 }],
    totalBruto: 16000,
    diskonNota: 0,
    ongkir: 0,
    totalNetto: 16000,
    pembayaran: [{ metode: 'qris', jumlah: 16000 }],
    kembalian: 0
  };

  const doc = buildReceipt(sale, TOKO);
  assert.equal(doc.some(l => l.content?.startsWith('Kurir:')), false);
  assert.equal(doc.some(l => l.content?.startsWith('HP:')), false);
  assert.equal(doc.some(l => l.content?.startsWith('Resi:')), false);
  assert.equal(doc.some(l => l.content?.startsWith('Catatan:')), false);
  assert.equal(doc.some(l => l.left === 'Ongkir'), false);
  assert.equal(doc.some(l => l.content === 'Pelanggan: Ani'), true);
  assert.equal(doc.some(l => l.content === 'Alamat: Jl. Kenanga 2'), true);
});

// --- reports.js ---

test('reports memisahkan omzet barang, ongkir pass-through, laba kotor, dan exclude void', () => {
  const sales = [
    // Walk-in biasa
    {
      void: false,
      tipeOrder: 'walkin',
      items: [{ qty: 2, hargaJualSnapshot: 10000, hppSnapshot: 7000, diskonItem: 0, subtotal: 20000 }],
      totalBruto: 20000,
      diskonNota: 0,
      ongkir: 0,
      totalNetto: 20000,
      pembayaran: [{ metode: 'tunai', jumlah: 20000 }]
    },
    // Delivery dengan ongkir 15.000 & diskon nota 2.000
    {
      void: false,
      tipeOrder: 'delivery',
      delivery: { nama: 'Budi', alamat: 'Jl. A' },
      items: [{ qty: 1, hargaJualSnapshot: 50000, hppSnapshot: 35000, diskonItem: 0, subtotal: 50000 }],
      totalBruto: 50000,
      diskonNota: 2000,
      ongkir: 15000,
      totalNetto: 63000,
      pembayaran: [{ metode: 'transfer', jumlah: 63000 }]
    },
    // Legacy delivery tanpa totalNetto
    {
      void: false,
      delivery: { nama: 'Citra', alamat: 'Jl. B' },
      items: [{ qty: 1, hargaJualSnapshot: 30000, hppSnapshot: 20000, diskonItem: 0, subtotal: 30000 }],
      totalBruto: 30000,
      diskonNota: 0,
      ongkir: 10000,
      pembayaran: [{ metode: 'qris', jumlah: 40000 }]
    },
    // Void delivery harus dikecualikan
    {
      void: true,
      tipeOrder: 'delivery',
      delivery: { nama: 'Batal', alamat: 'Jl. Z' },
      items: [{ qty: 3, hargaJualSnapshot: 50000, hppSnapshot: 10000, diskonItem: 0, subtotal: 150000 }],
      totalBruto: 150000,
      diskonNota: 0,
      ongkir: 25000,
      totalNetto: 175000,
      pembayaran: [{ metode: 'transfer', jumlah: 175000 }]
    }
  ];

  // Laba kotor murni barang (tanpa ongkir):
  // Walk-in: (10000-7000)*2 = 6000
  // Delivery 1: (50000-35000)*1 - 2000 = 13000
  // Delivery 2: (30000-20000)*1 = 10000
  assert.equal(labaKotor(sales), 29000);

  // Total ongkir non-void: 15000 + 10000 = 25000
  assert.equal(totalOngkir(sales), 25000);

  // Omzet barang non-void: 20000 + (63000 - 15000) + 30000 = 98000
  assert.equal(omzetBarang(sales), 98000);

  assert.deepEqual(ringkasanDelivery(sales), {
    jumlahDelivery: 2,
    omzetBarangDelivery: 78000,
    totalOngkirDelivery: 25000
  });

  // omzetPerMetode memakai totalNetto (penerimaan per metode bayar)
  assert.deepEqual(omzetPerMetode(sales), {
    tunai: 20000,
    transfer: 63000,
    qris: 40000
  });
});

// --- shift.js ---

test('shift menghitung kas laci hanya dari tunai termasuk ongkir, transfer tidak masuk laci', () => {
  const shift = { modalAwal: 100000 };
  const sales = [
    // Delivery bayar tunai (barang 50.000 + ongkir 10.000 = 60.000, bayar 100.000, kembali 40.000)
    {
      void: false,
      tipeOrder: 'delivery',
      totalNetto: 60000,
      ongkir: 10000,
      pembayaran: [{ metode: 'tunai', jumlah: 100000 }],
      kembalian: 40000
    },
    // Delivery bayar transfer (barang 40.000 + ongkir 15.000 = 55.000)
    {
      void: false,
      tipeOrder: 'delivery',
      totalNetto: 55000,
      ongkir: 15000,
      pembayaran: [{ metode: 'transfer', jumlah: 55000 }],
      kembalian: 0
    }
  ];

  assert.equal(totalTunaiPenjualan(sales), 60000);
  assert.equal(hitungKasSistem(shift, sales, []), 160000);
  assert.deepEqual(ringkasanPerMetode(sales), { tunai: 60000, transfer: 55000 });
});

// --- renderInvoiceImage.js (buildInvoiceData murni) ---

test('buildInvoiceData menormalisasi pending deliveryOrder', () => {
  const pending = {
    noOrder: 'DO-2612-0007',
    tanggal: 1766457600000,
    kasir: 'Rina',
    statusBayar: 'belum_bayar',
    items: [{ nama: 'Minyak 2L', qty: 2, hargaJualSnapshot: 36000, diskonItem: 2000, subtotal: 70000 }],
    diskonNota: 5000,
    ongkir: 12000,
    totalBruto: 70000,
    totalNetto: 77000,
    delivery: {
      customerId: 'cus_1',
      nama: 'Dedi',
      telepon: '081299998888',
      alamat: 'Jl. Diponegoro No. 10',
      kurir: 'GoSend',
      catatan: 'Rumah pagar hitam'
    }
  };

  const data = buildInvoiceData(pending, TOKO);
  assert.equal(data.noDokumen, 'DO-2612-0007');
  assert.equal(data.statusBayar, 'belum_bayar');
  assert.equal(data.showLunasStamp, false);
  assert.equal(data.paidAt, null);
  assert.equal(data.totalBruto, 70000);
  assert.equal(data.diskonNota, 5000);
  assert.equal(data.ongkir, 12000);
  assert.equal(data.totalNetto, 77000);
  assert.equal(data.toko.rekening, TOKO.rekening);
  assert.equal(data.delivery.nama, 'Dedi');
  assert.equal(data.delivery.statusKirim, 'menunggu_bayar');
  assert.deepEqual(data.pembayaran, []);
});

test('buildInvoiceData menormalisasi sale lunas', () => {
  const sale = {
    noStruk: 'TRX-2612-0010',
    tanggal: 1766457600000,
    kasir: 'Toby',
    tipeOrder: 'delivery',
    items: [{ nama: 'Telur 1kg', qty: 1, hargaJualSnapshot: 28000, diskonItem: 0, subtotal: 28000 }],
    diskonNota: 0,
    ongkir: 8000,
    totalBruto: 28000,
    totalNetto: 36000,
    pembayaran: [{ metode: 'tunai', jumlah: 50000 }],
    kembalian: 14000,
    delivery: { nama: 'Eko', alamat: 'Jl. Sudirman 8', resi: 'RESI-01', statusKirim: 'dikirim' }
  };

  const data = buildInvoiceData(sale, TOKO);
  assert.equal(data.noDokumen, 'TRX-2612-0010');
  assert.equal(data.statusBayar, 'lunas');
  assert.equal(data.showLunasStamp, true);
  assert.equal(data.paidAt, 1766457600000);
  assert.equal(data.totalNetto, 36000);
  assert.equal(data.kembalian, 14000);
  assert.equal(data.delivery.resi, 'RESI-01');
  assert.equal(data.delivery.statusKirim, 'dikirim');
  assert.deepEqual(data.pembayaran, [{ metode: 'tunai', jumlah: 50000 }]);
});

test('buildInvoiceData menormalisasi draft preview tanpa noStruk/noOrder/total', () => {
  const draft = {
    items: [
      { nama: 'Kopi Sachet', qty: 3, hargaJual: 2000, diskonItem: 500 },
      { nama: 'Teh Celup', qty: 1, harga: 8000 }
    ],
    diskonNota: 1000,
    ongkir: 10000,
    delivery: { nama: 'Fajar', alamat: 'Jl. Mawar 3' },
    kasir: 'Toby'
  };

  const data = buildInvoiceData(draft, TOKO);
  assert.equal(data.noDokumen, 'DRAFT');
  assert.equal(data.statusBayar, 'belum_bayar');
  assert.equal(data.showLunasStamp, false);
  assert.equal(data.paidAt, null);
  assert.equal(data.items[0].subtotal, 5500);
  assert.equal(data.items[1].subtotal, 8000);
  assert.equal(data.totalBruto, 13500);
  assert.equal(data.totalNetto, 22500);
  assert.equal(data.tanggal, null);
});

test('buildInvoiceData menampilkan stempel LUNAS dan memprioritaskan dilunasiPada untuk pelunasan pending delivery', () => {
  const createdAt = 1766457600000;
  const settledAt = 1766468100000;
  const settled = {
    noStruk: 'TRX-2612-0011',
    noOrder: 'DO-2612-0007',
    tanggal: createdAt,
    dilunasiPada: settledAt,
    statusBayar: 'lunas',
    items: [{ nama: 'Minyak 2L', qty: 1, hargaJualSnapshot: 36000, subtotal: 36000 }],
    pembayaran: [{ metode: 'transfer', jumlah: 36000 }]
  };

  const withSettledAt = buildInvoiceData(settled, TOKO);
  assert.equal(withSettledAt.showLunasStamp, true);
  assert.equal(withSettledAt.paidAt, settledAt);

  // Fallback ke Date.now() jika tidak ada dilunasiPada maupun tanggal
  const before = Date.now();
  const withoutTs = buildInvoiceData({
    noStruk: 'TRX-2612-0012',
    statusBayar: 'lunas',
    items: [],
    pembayaran: [{ metode: 'tunai', jumlah: 10000 }]
  }, TOKO);
  const after = Date.now();
  assert.equal(withoutTs.showLunasStamp, true);
  assert.equal(typeof withoutTs.paidAt, 'number');
  assert.ok(withoutTs.paidAt >= before && withoutTs.paidAt <= after);
});

// --- importPelanggan.js ---

test('parseImportPelanggan mendukung JSON array langsung, { customers }, { data }, dan error JSON', () => {
  const arrJson = JSON.stringify([
    { name: 'Budi', phone: '08123456789', address: 'Jl. A', city: 'Bandung', notes: 'Langganan' },
    { nama: '', telepon: '0811111111', alamat: 'Jl. Kosong' }
  ]);
  const r1 = parseImportPelanggan(arrJson, 'pelanggan.json');
  assert.equal(r1.valid.length, 1);
  assert.deepEqual(r1.valid[0], {
    nama: 'Budi',
    telepon: '08123456789',
    alamat: 'Jl. A, Bandung',
    catatan: 'Langganan'
  });
  assert.equal(r1.errors.length, 1);
  assert.equal(r1.errors[0].row, 2);

  const wrappedCustomers = JSON.stringify({
    customers: [{ customer_name: 'Sari', wa: '0822', shipping_address: '' }]
  });
  const r2 = parseImportPelanggan(wrappedCustomers);
  assert.deepEqual(r2.valid, [{ nama: 'Sari', telepon: '0822', alamat: '-', catatan: '' }]);
  assert.equal(r2.errors.length, 0);

  const wrappedData = JSON.stringify({
    data: [{ pelanggan: 'Dedi', mobile: '0833', alamat: 'Jl. Mawar', email: 'dedi@example.com' }]
  });
  const r3 = parseImportPelanggan(wrappedData, 'export.json');
  assert.deepEqual(r3.valid, [{ nama: 'Dedi', telepon: '0833', alamat: 'Jl. Mawar', catatan: 'dedi@example.com' }]);

  const bad = parseImportPelanggan('{bukan json}', 'rusak.json');
  assert.equal(bad.valid.length, 0);
  assert.equal(bad.errors.length, 1);
});

test('parseImportPelanggan mendukung CSV semicolon gaya Indonesia dengan quoted fields dan CRLF', () => {
  const csv = [
    'Nama Pelanggan;No. HP;Alamat Lengkap;Catatan',
    'Andi Wijaya;0812-3456-7890;"Jl. Melati No. 5, RT 02; Belakang Pasar";"Titip ""satpam"""',
    ';08999999999;Jl. Tanpa Nama;Skip',
    'Rina;08567891234;;'
  ].join('\r\n');

  const res = parseImportPelanggan(csv, 'pelanggan.csv');
  assert.equal(res.valid.length, 2);
  assert.deepEqual(res.valid[0], {
    nama: 'Andi Wijaya',
    telepon: '0812-3456-7890',
    alamat: 'Jl. Melati No. 5, RT 02; Belakang Pasar',
    catatan: 'Titip "satpam"'
  });
  assert.deepEqual(res.valid[1], {
    nama: 'Rina',
    telepon: '08567891234',
    alamat: '-',
    catatan: ''
  });
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].row, 3);
});

test('parseImportPelanggan mendukung CSV comma gaya Olsera dengan kolom address + city terpisah', () => {
  const csv = [
    'Customer Name,Phone Number,Address,City,Province,Email',
    '"Toko Harapan",081111222333,"Jl. Sudirman No. 10",Jakarta Selatan,DKI Jakarta,harapan@mail.test',
    '"Tanpa Alamat",082222333444,,,,',
    ',083333444555,"Jl. X",Bogor,Jawa Barat,'
  ].join('\n');

  const res = parseImportPelanggan(csv, 'olsera_customers.csv');
  assert.equal(res.valid.length, 2);
  assert.deepEqual(res.valid[0], {
    nama: 'Toko Harapan',
    telepon: '081111222333',
    alamat: 'Jl. Sudirman No. 10, Jakarta Selatan, DKI Jakarta',
    catatan: 'harapan@mail.test'
  });
  assert.deepEqual(res.valid[1], {
    nama: 'Tanpa Alamat',
    telepon: '082222333444',
    alamat: '-',
    catatan: ''
  });
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].row, 4);
});

// --- resolveCheckoutPayments & customerService cache ---

test('resolveCheckoutPayments mendukung auto-tunai uang pas dan split payment', () => {
  assert.deepEqual(resolveCheckoutPayments([], 50000, 50000), [{ metode: 'tunai', jumlah: 50000 }]);
  assert.deepEqual(
    resolveCheckoutPayments([{ metode: 'qris', jumlah: 30000 }], 20000, 50000),
    [{ metode: 'qris', jumlah: 30000 }, { metode: 'tunai', jumlah: 20000 }]
  );
  // Jika sudah lunas, pending cash tidak ditambahkan ganda
  assert.deepEqual(
    resolveCheckoutPayments([{ metode: 'transfer', jumlah: 50000 }], 50000, 50000),
    [{ metode: 'transfer', jumlah: 50000 }]
  );
});

test('customerService cache mempercepat cariPelanggan 3000 data dan ter-invalidasi dengan benar', async () => {
  const prevIDB = globalThis.indexedDB;
  const rowsMap = new Map();
  let getAllCount = 0;

  for (let i = 1; i <= 3000; i++) {
    rowsMap.set(`cus_${i}`, {
      id: `cus_${i}`,
      nama: i === 2792 ? 'Budi Hartono Spesial' : `Pelanggan ${i}`,
      telepon: i === 2792 ? '0812-9876-5432' : `0810000${String(i).padStart(4, '0')}`,
      alamat: i === 2792 ? 'Jl. Melati No. 88, Bandung' : `Jl. Contoh No. ${i}`,
      catatan: i % 2 === 0 ? 'whatsapp' : 'tokopedia',
      dibuat: i,
      diubah: i
    });
  }

  const fakeDB = {
    transaction(_storeNames, _mode) {
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore() {
          return {
            getAll() {
              getAllCount++;
              const req = { result: Array.from(rowsMap.values()), onsuccess: null, onerror: null };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            },
            get(key) {
              const req = { result: rowsMap.get(key), onsuccess: null, onerror: null };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            },
            put(rec) {
              rowsMap.set(rec.id, rec);
              const req = { result: rec.id, onsuccess: null, onerror: null };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            }
          };
        },
        abort() {
          queueMicrotask(() => tx.onabort?.());
        }
      };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    }
  };

  globalThis.indexedDB = {
    open() {
      const req = { result: fakeDB, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  };

  try {
    invalidateCustomerCache();

    // Panggilan pertama mengisi cache
    const all = await listPelanggan();
    assert.equal(all.length, 3000);
    assert.equal(all[0].id, 'cus_3000'); // urut diubah desc
    assert.equal(getAllCount, 1);

    // Search berulang membaca dari cache (getAllCount tetap 1)
    const defaultLimit = await cariPelanggan('');
    assert.equal(defaultLimit.length, 15);
    assert.equal(getAllCount, 1);

    const byName = await cariPelanggan('budi hartono');
    assert.equal(byName.length, 1);
    assert.equal(byName[0].id, 'cus_2792');

    const byPhoneDigits = await cariPelanggan('081298765432');
    assert.equal(byPhoneDigits.length, 1);
    assert.equal(byPhoneDigits[0].id, 'cus_2792');

    const byMultiToken = await cariPelanggan('budi bandung');
    assert.equal(byMultiToken.length, 1);
    assert.equal(byMultiToken[0].id, 'cus_2792');
    assert.equal(getAllCount, 1);

    // Perubahan eksternal (simulasi restore DB) belum terlihat sampai invalidateCustomerCache()
    rowsMap.set('cus_ext', {
      id: 'cus_ext',
      nama: 'Pelanggan Restore',
      telepon: '089988776655',
      alamat: 'Jl. Restore 1',
      catatan: 'backup',
      dibuat: 999999,
      diubah: 999999
    });
    assert.equal((await cariPelanggan('Pelanggan Restore')).length, 0);
    assert.equal(getAllCount, 1);

    invalidateCustomerCache();
    const afterInvalidate = await cariPelanggan('Pelanggan Restore');
    assert.equal(afterInvalidate.length, 1);
    assert.equal(getAllCount, 2);

    // upsertPelanggan otomatis invalidasi cache
    await upsertPelanggan({
      nama: 'Siti Upsert Baru',
      telepon: '085511223344',
      alamat: 'Jl. Anggrek 9',
      catatan: 'whatsapp'
    });
    const afterUpsert = await cariPelanggan('Siti Upsert Baru');
    assert.equal(afterUpsert.length, 1);

    // importPelangganBulk otomatis invalidasi cache
    const resBulk = await importPelangganBulk([
      { nama: 'Andi Bulk Baru', telepon: '087766554433', alamat: 'Jl. Mawar 12', catatan: 'tokopedia' }
    ]);
    assert.equal(resBulk.baru, 1);
    const afterBulk = await cariPelanggan('Andi Bulk Baru');
    assert.equal(afterBulk.length, 1);
  } finally {
    invalidateCustomerCache();
    globalThis.indexedDB = prevIDB;
  }
});
