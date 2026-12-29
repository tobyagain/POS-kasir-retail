// Regression test suite untuk seluruh temuan cross-audit pasca-implementasi (RC v1.2.2)
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installFakeGlobals } from './helpers/fakeIdb.js';
import { openDB, closeDB, put, getByKey, getAll } from '../src/data/db.js';
import { buatProduk } from '../src/services/productService.js';
import { simpanBarangMasuk, koreksiBarangMasuk } from '../src/services/purchaseService.js';
import { bukaShift, tutupShift } from '../src/services/shiftService.js';
import { simpanPenjualan, voidPenjualan } from '../src/services/saleService.js';
import { buatReturPenjualan } from '../src/services/returnService.js';
import { laporanOmzetProfit } from '../src/services/reportService.js';
import { archiveOldData, restoreArchive } from '../src/services/archiveService.js';
import { listHeldOrders, countHeldOrders } from '../src/services/holdOrderService.js';
import { hitungKoreksiPembelian } from '../src/core/hpp.js';
import { invalidateCustomerCache } from '../src/services/customerService.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Release Candidate v1.2.2 — Audit Regression Tests (Static Integrity)', () => {
  it('kasir.js mendefinisikan getCartQtyMap dan syncCatalogCartBadges (cegah ReferenceError)', () => {
    const kasirSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'ui', 'kasir.js'), 'utf8');
    assert.match(kasirSrc, /function getCartQtyMap\s*\(/);
    assert.match(kasirSrc, /function syncCatalogCartBadges\s*\(/);
  });

  it('produk.js mengimpor SATUAN_VALID sebagai sumber tunggal 19 satuan retail', () => {
    const produkSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'ui', 'produk.js'), 'utf8');
    assert.match(produkSrc, /SATUAN_VALID/);
    assert.equal(produkSrc.includes('simpanBarangMasuk'), false, 'dead import simpanBarangMasuk harus bersih');
  });

  it('versi rilis sinkron di package.json, tauri.conf.json, dan Cargo.toml === 1.2.2', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    const tauri = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    const cargo = fs.readFileSync(path.join(ROOT_DIR, 'src-tauri', 'Cargo.toml'), 'utf8');
    const cargoMatch = cargo.match(/^version\s*=\s*"([^"]+)"/m);
    assert.equal(pkg.version, '1.2.2');
    assert.equal(tauri.version, '1.2.2');
    assert.equal(cargoMatch?.[1], '1.2.2');
  });
});

describe('Release Candidate v1.2.2 — Audit Regression Tests (Data, Core, Services)', () => {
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

  it('voidPenjualan menolak transaksi yang sudah pernah diretur (cegah double-restore & double-refund)', async () => {
    const sh = await bukaShift({ kasir: 'Kasir', modalAwal: 100000 });
    const p = await buatProduk({ nama: 'Pulpen', satuan: 'pcs', hargaJual: 10000 });
    await simpanBarangMasuk({ supplier: 'Sup', items: [{ produkId: p.id, qty: 10, hargaBeli: 5000 }] });

    const sale = await simpanPenjualan({
      shiftId: sh.id,
      items: [{ produkId: p.id, nama: p.nama, qty: 2, hargaJualSnapshot: 10000, subtotal: 20000 }],
      pembayaran: [{ metode: 'tunai', jumlah: 20000 }],
      kasir: 'Kasir'
    });

    await buatReturPenjualan({
      saleId: sale.id,
      shiftId: sh.id,
      items: [{ produkId: p.id, qty: 1, kondisi: 'layak' }],
      metodeRefund: 'tunai',
      kasir: 'Kasir'
    });

    await assert.rejects(() => voidPenjualan(sale.id, 'Coba void', 'selesai'), /diretur/i);
    assert.equal((await getByKey('products', p.id)).stok, 9);
  });

  it('archiveOldData & restoreArchive menyertakan store returns (0 orphan)', async () => {
    const oldTs = Date.now() - 400 * 86400000;
    const cutoff = Date.now() - 100 * 86400000;

    await put('shifts', { id: 'sh_old', kasir: 'Lama', buka: oldTs, tutup: oldTs + 3600000, status: 'closed', modalAwal: 0 });
    await put('sales', { id: 'sal_old', noStruk: 'TRX-OLD', shiftId: 'sh_old', tanggal: oldTs + 1000, totalNetto: 10000, items: [], pembayaran: [] });
    await put('returns', { id: 'ret_old', noRetur: 'RET-OLD', shiftId: 'sh_old', saleId: 'sal_old', tanggal: oldTs + 2000, totalRefund: 5000, items: [] });

    const { archived, deletedCounts } = await archiveOldData(cutoff);
    assert.equal(deletedCounts.returns, 1);
    assert.equal((await getAll('returns')).length, 0);

    const restored = await restoreArchive(archived);
    assert.equal(restored.restored.returns, 1);
    assert.equal((await getAll('returns')).length, 1);
  });

  it('hitungKoreksiPembelian tidak menjatuhkan HPP ke 0 saat stok sebagian terjual & koreksiBarangMasuk aman untuk duplikat produkId', async () => {
    const calc = hitungKoreksiPembelian({
      stokSaatIni: 1,
      hppSaatIni: 20000,
      qtyLama: 10,
      hargaBeliLama: 20000,
      qtyBaru: 10,
      hargaBeliBaru: 10000
    });
    assert.equal(calc.peringatanStokTerjual, true);
    assert.equal(calc.hppBaru, 10000, 'HPP tidak boleh jatuh ke 0');

    // Nota barang masuk dengan 2 baris produkId sama
    const p = await buatProduk({ nama: 'Beras', satuan: 'kg', hargaJual: 20000 });
    const bm = await simpanBarangMasuk({
      supplier: 'Sup',
      items: [
        { produkId: p.id, qty: 5, hargaBeli: 10000 },
        { produkId: p.id, qty: 5, hargaBeli: 12000 },
      ]
    });
    assert.equal((await getByKey('products', p.id)).stok, 10);

    // Koreksi hanya baris ke-1 (index 1) dari 5@12000 menjadi 3@15000
    await koreksiBarangMasuk({
      purchaseId: bm.id,
      items: [
        { itemIndex: 0, produkId: p.id, qty: 5, hargaBeli: 10000 },
        { itemIndex: 1, produkId: p.id, qty: 3, hargaBeli: 15000 },
      ],
      alasan: 'Koreksi baris kedua saja'
    });
    const updatedP = await getByKey('products', p.id);
    assert.equal(updatedP.stok, 8);
    // nilai = 5*10000 + 3*15000 = 95000 -> 95000 / 8 = 11875
    assert.equal(updatedP.hpp, 11875);
  });

  it('rincianProdukTerjual & rekapHarian cocok 100% dengan laporanOmzetProfit saat ada retur layak & rusak', async () => {
    const sh = await bukaShift({ kasir: 'Owner', modalAwal: 0 });
    const p1 = await buatProduk({ nama: 'Item A', satuan: 'pcs', hargaJual: 50000 });
    const p2 = await buatProduk({ nama: 'Item B', satuan: 'pcs', hargaJual: 30000 });
    await simpanBarangMasuk({
      supplier: 'Sup',
      items: [
        { produkId: p1.id, qty: 10, hargaBeli: 30000 },
        { produkId: p2.id, qty: 10, hargaBeli: 15000 },
      ]
    });

    const sale = await simpanPenjualan({
      shiftId: sh.id,
      items: [
        { produkId: p1.id, nama: p1.nama, qty: 2, hargaJualSnapshot: 50000, subtotal: 100000 },
        { produkId: p2.id, nama: p2.nama, qty: 1, hargaJualSnapshot: 30000, subtotal: 30000 },
      ],
      pembayaran: [{ metode: 'tunai', jumlah: 130000 }],
      kasir: 'Owner'
    });

    await buatReturPenjualan({
      saleId: sale.id,
      shiftId: sh.id,
      items: [
        { produkId: p1.id, qty: 1, kondisi: 'layak' },
        { produkId: p2.id, qty: 1, kondisi: 'rusak' },
      ],
      metodeRefund: 'tunai',
      kasir: 'Owner'
    });

    const now = Date.now();
    const lap = await laporanOmzetProfit(now - 86400000, now + 86400000);

    const sumProdOmzet = lap.rincianProduk.reduce((s, r) => s + r.totalOmzet, 0);
    const sumProdHpp = lap.rincianProduk.reduce((s, r) => s + r.totalHpp, 0);
    const sumProdLaba = lap.rincianProduk.reduce((s, r) => s + r.totalLaba, 0);
    assert.equal(sumProdOmzet, lap.omzetBarang);
    assert.equal(sumProdHpp, lap.totalHpp);
    assert.equal(sumProdLaba, lap.labaKotor);

    const sumDayOmzet = lap.rekapHarian.reduce((s, d) => s + d.omzet, 0);
    const sumDayHpp = lap.rekapHarian.reduce((s, d) => s + d.hpp, 0);
    const sumDayLaba = lap.rekapHarian.reduce((s, d) => s + d.labaKotor, 0);
    assert.equal(sumDayOmzet, lap.omzetBarang);
    assert.equal(sumDayHpp, lap.totalHpp);
    assert.equal(sumDayLaba, lap.labaKotor);
  });

  it('holdOrderService migrasi paralel tidak menduplikasi order legacy', async () => {
    globalThis.localStorage.setItem('pos_held_orders_v1', JSON.stringify([
      { id: 'hld_par_1', seq: 1, label: 'Parkir #1', tanggal: 1700000000000, items: [{ produkId: 'p1', qty: 1, nama: 'A', hargaJualSnapshot: 1000, subtotal: 1000 }], totalQty: 1, totalNetto: 1000 }
    ]));

    const [list, count] = await Promise.all([listHeldOrders(), countHeldOrders()]);
    assert.equal(list.length, 1);
    assert.equal(count, 1);
    assert.equal((await getAll('heldOrders')).length, 1);
    assert.equal(globalThis.localStorage.getItem('pos_held_orders_v1'), null);
  });
});
