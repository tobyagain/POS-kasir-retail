// Unit & integration tests untuk Paket 2 (Wave 2 — UX Kasir Cepat & Optimasi Performa PC Lokal)
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { installFakeGlobals } from './helpers/fakeIdb.js';
import { openDB, closeDB, put, countByIndex, getAll } from '../src/data/db.js';
import { extractCategories, filterAndSortProducts } from '../src/core/productSearch.js';
import { getNextWholesaleTier } from '../src/core/wholesale.js';
import { hitungDiskonNota } from '../src/core/checkout.js';
import { buatProduk, buatProdukBatch } from '../src/services/productService.js';
import { bukaShift, tutupShift } from '../src/services/shiftService.js';
import { simpanBarangMasuk } from '../src/services/purchaseService.js';
import { simpanPenjualan, cariPenjualan } from '../src/services/saleService.js';
import { buatPendingDelivery, countPendingDelivery, listDeliverySemua } from '../src/services/deliveryOrderService.js';
import { upsertPelanggan, getRiwayatPelanggan, invalidateCustomerCache } from '../src/services/customerService.js';
import { opnameStok, getLastOpnameMap } from '../src/services/stockService.js';

describe('Wave 2 Core Helpers', () => {
  it('extractCategories mengembalikan kategori unik terurut numeric id-ID dan mengabaikan nonaktif', () => {
    const cats = extractCategories([
      { kategori: 'Rak 10', aktif: true },
      { kategori: 'Rak 2', aktif: true },
      { kategori: 'Minuman', aktif: true },
      { kategori: 'Minuman', aktif: true },
      { kategori: '', aktif: true },
      { kategori: 'Arsip', aktif: false },
    ]);
    assert.deepEqual(cats, ['Minuman', 'Rak 2', 'Rak 10']);
  });

  it('filterAndSortProducts mendukung filter kategori case-insensitive dan Semua', () => {
    const products = [
      { id: '1', nama: 'Teh Botol', kategori: 'Minuman', stok: 5, aktif: true },
      { id: '2', nama: 'Indomie', kategori: 'Makanan', stok: 5, aktif: true },
    ];
    assert.equal(filterAndSortProducts(products, { kategori: 'Semua' }).length, 2);
    assert.equal(filterAndSortProducts(products, { kategori: '' }).length, 2);
    assert.deepEqual(
      filterAndSortProducts(products, { kategori: 'minuman' }).map(p => p.id),
      ['1']
    );
  });

  it('getNextWholesaleTier mengembalikan tier terdekat berikutnya atau null', () => {
    const tiers = [
      { minQty: 5, harga: 9000 },
      { minQty: 12, harga: 8000 },
      { minQty: 24, harga: 7500 },
    ];
    assert.deepEqual(getNextWholesaleTier(tiers, 3), { minQty: 5, harga: 9000, needQty: 2 });
    assert.deepEqual(getNextWholesaleTier(tiers, 5), { minQty: 12, harga: 8000, needQty: 7 });
    assert.equal(getNextWholesaleTier(tiers, 24), null);
    assert.equal(getNextWholesaleTier(tiers, 0), null);
    assert.equal(getNextWholesaleTier([], 2), null);
  });

  it('hitungDiskonNota mendukung mode rp dan pct dengan clamping aman', () => {
    assert.equal(hitungDiskonNota({ subtotal: 100000, mode: 'rp', value: 15000 }), 15000);
    assert.equal(hitungDiskonNota({ subtotal: 100000, mode: 'rp', value: 250000 }), 100000);
    assert.equal(hitungDiskonNota({ subtotal: 100000, mode: 'rp', value: -500 }), 0);
    assert.equal(hitungDiskonNota({ subtotal: 100000, mode: 'pct', value: 15 }), 15000);
    assert.equal(hitungDiskonNota({ subtotal: 99999, mode: 'pct', value: 10 }), 10000);
    assert.equal(hitungDiskonNota({ subtotal: 100000, mode: 'pct', value: 150 }), 100000);
  });
});

describe('Wave 2 IndexedDB Index Optimizations & Batch Services', () => {
  let env;

  beforeEach(async () => {
    closeDB();
    invalidateCustomerCache();
    env = installFakeGlobals();
    await openDB();
  });

  afterEach(() => {
    closeDB();
    invalidateCustomerCache();
    env.restore();
  });

  it('countByIndex menghitung record index tanpa full scan', async () => {
    await buatProduk({ nama: 'A', satuan: 'pcs', hargaJual: 1000 });
    await buatProduk({ nama: 'B', satuan: 'pcs', hargaJual: 2000 });
    await buatPendingDelivery({
      items: [{ produkId: 'p1', nama: 'A', qty: 1, hargaJualSnapshot: 1000, hppSnapshot: 500, subtotal: 1000 }],
      delivery: { nama: 'Siti', alamat: 'Jl. 1' },
      kasir: 'Kasir'
    });
    assert.equal(await countByIndex('deliveryOrders', 'statusBayar', 'belum_bayar'), 1);
    assert.equal(await countPendingDelivery(), 1);
  });

  it('buatProdukBatch menyisipkan banyak produk secara atomik, tolak duplikat barcode, dan catat saldo awal', async () => {
    await buatProduk({ barcode: 'DUP-DB', nama: 'Sudah Ada', satuan: 'pcs', hargaJual: 5000 });

    const res = await buatProdukBatch([
      { barcode: 'NEW-1', nama: 'Produk 1', satuan: 'pcs', hargaJual: 10000, stokMin: 2, hpp: 7000, stok: 5 },
      { barcode: 'NEW-2', nama: 'Produk 2', satuan: 'box', hargaJual: 20000, stokMin: 1, hpp: 0, stok: 0 },
      { barcode: 'NEW-1', nama: 'Duplikat Batch', satuan: 'pcs', hargaJual: 11000 },
      { barcode: 'DUP-DB', nama: 'Duplikat DB', satuan: 'pcs', hargaJual: 12000 },
      { barcode: 'NEG-1', nama: 'Harga Negatif', satuan: 'pcs', hargaJual: -500 },
    ]);

    assert.equal(res.insertedCount, 2);
    assert.equal(res.skipped, 3);
    assert.equal(res.errors.length, 3);
    assert.equal(res.saldoAwalCount, 1);

    const moves = await getAll('stockMoves');
    assert.equal(moves.length, 1);
    assert.equal(moves[0].tipe, 'masuk');
    assert.equal(moves[0].refNo, 'IMPORT-CSV');
    assert.equal(moves[0].saldoSesudah, 5);
  });

  it('getLastOpnameMap mengambil tanggal opname terbaru per produk dalam 1 query', async () => {
    const p1 = await buatProduk({ nama: 'Gula', satuan: 'kg', hargaJual: 16000 });
    const p2 = await buatProduk({ nama: 'Kopi', satuan: 'pcs', hargaJual: 5000 });
    await opnameStok(p1.id, 10);
    await new Promise(r => setTimeout(r, 10));
    await opnameStok(p1.id, 8);
    await opnameStok(p2.id, 3);

    const map = await getLastOpnameMap();
    assert.ok(map instanceof Map);
    assert.equal(map.size, 2);
    assert.ok(map.get(p1.id) > 0);
    assert.ok(map.get(p2.id) > 0);
  });

  it('listDeliverySemua, getRiwayatPelanggan, dan cariPenjualan lintas shift berjalan akurat', async () => {
    const sh1 = await bukaShift({ kasir: 'Kasir 1', modalAwal: 0 });
    const cus = await upsertPelanggan({ nama: 'Budi Wijaya', telepon: '081234567890', alamat: 'Jl. Merdeka 1' });
    const p = await buatProduk({ nama: 'Teh', satuan: 'pcs', hargaJual: 10000 });
    await simpanBarangMasuk({ supplier: 'S', items: [{ produkId: p.id, qty: 20, hargaBeli: 6000 }] });

    const s1 = await simpanPenjualan({
      shiftId: sh1.id,
      items: [{ produkId: p.id, nama: p.nama, qty: 1, hargaJualSnapshot: 10000, subtotal: 10000 }],
      customerId: cus.id,
      tipeOrder: 'walkin',
      pembayaran: [{ metode: 'tunai', jumlah: 10000 }],
      kasir: 'Kasir 1'
    });
    await tutupShift(sh1.id, 10000);

    const sh2 = await bukaShift({ kasir: 'Kasir 2', modalAwal: 0 });
    const s2 = await simpanPenjualan({
      shiftId: sh2.id,
      items: [{ produkId: p.id, nama: p.nama, qty: 2, hargaJualSnapshot: 10000, subtotal: 20000 }],
      ongkir: 5000,
      tipeOrder: 'delivery',
      delivery: { customerId: cus.id, nama: cus.nama, telepon: cus.telepon, alamat: cus.alamat, kurir: 'Kurir Lokal' },
      pembayaran: [{ metode: 'transfer', jumlah: 25000 }],
      kasir: 'Kasir 2'
    });

    await buatPendingDelivery({
      items: [{ produkId: p.id, nama: p.nama, qty: 1, hargaJualSnapshot: 10000, hppSnapshot: 6000, subtotal: 10000 }],
      delivery: { customerId: cus.id, nama: cus.nama, telepon: cus.telepon, alamat: cus.alamat },
      kasir: 'Kasir 2'
    });

    const dlv = await listDeliverySemua();
    assert.equal(dlv.pending.length, 1);
    assert.equal(dlv.paid.length, 1);
    assert.equal(dlv.paid[0].id, s2.id);

    const riwayatById = await getRiwayatPelanggan(cus.id);
    assert.equal(riwayatById.sales.length, 2);
    assert.equal(riwayatById.pendingOrders.length, 1);
    assert.equal(riwayatById.totalBelanja, 35000);

    // Cari lintas shift berdasarkan noStruk & nama pelanggan
    const foundByStruk = await cariPenjualan({ query: s1.noStruk, includeVoid: true });
    assert.equal(foundByStruk.length, 1);
    assert.equal(foundByStruk[0].id, s1.id);

    const foundByName = await cariPenjualan({ query: 'budi wijaya', includeVoid: true });
    assert.equal(foundByName.length, 1);
    assert.equal(foundByName[0].id, s2.id);

    const foundShift2 = await cariPenjualan({ shiftId: sh2.id, includeVoid: true });
    assert.equal(foundShift2.length, 1);
    assert.equal(foundShift2[0].id, s2.id);
  });
});
