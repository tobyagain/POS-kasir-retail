// Integration & unit tests untuk seluruh fix P0 Wave 1 (core, print, dan services dengan fakeIdb zero-dependency)
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { installFakeGlobals } from './helpers/fakeIdb.js';
import { openDB, closeDB, getByKey, getAll, put } from '../src/data/db.js';
import { alokasiPembayaranNetto, buildLaporanCSV } from '../src/core/reports.js';
import { hitungHppBaru } from '../src/core/hpp.js';
import { parseCSV, parseAngka, rowToProduk } from '../src/core/importProduk.js';
import { renderESCPOS, sanitizeEscposText } from '../src/print/renderESCPOS.js';
import { buildInvoiceData } from '../src/print/renderInvoiceImage.js';
import { buatProduk, updateProduk } from '../src/services/productService.js';
import { simpanBarangMasuk } from '../src/services/purchaseService.js';
import { bukaShift, tutupShift, getShiftTerbuka } from '../src/services/shiftService.js';
import { catatCashflow } from '../src/services/cashflowService.js';
import { simpanPenjualan, voidPenjualan, getPenjualan } from '../src/services/saleService.js';
import { buatPendingDelivery, lunasiPendingDelivery, getPendingDelivery } from '../src/services/deliveryOrderService.js';
import {
  listHeldOrders,
  countHeldOrders,
  saveHeldOrder,
  takeHeldOrder,
  deleteHeldOrder,
  clearHeldOrders
} from '../src/services/holdOrderService.js';
import { upsertPelanggan, importPelangganBulk, getRiwayatPelanggan, invalidateCustomerCache } from '../src/services/customerService.js';
import { exportDatabase, importDatabase } from '../src/services/reportService.js';
import { archiveOldData } from '../src/services/archiveService.js';

describe('P0 Core & Print Fixes', () => {
  it('alokasiPembayaranNetto hanya memotong kembalian dari tunai + CSV label Penerimaan', () => {
    const alloc = alokasiPembayaranNetto({
      totalNetto: 100000,
      pembayaran: [
        { metode: 'qris', jumlah: 60000 },
        { metode: 'tunai', jumlah: 50000 }
      ]
    });
    assert.deepEqual(alloc, [
      { metode: 'qris', jumlah: 60000 },
      { metode: 'tunai', jumlah: 40000 }
    ]);

    const csv = buildLaporanCSV({
      dariLabel: '2026-12-01',
      sampaiLabel: '2026-12-02',
      laporan: {
        totalTransaksi: 1,
        omzet: 100000,
        labaKotor: 20000,
        biayaOperasional: 0,
        labaBersih: 20000,
        perMetode: { qris: 60000, tunai: 40000 }
      }
    });
    assert.match(csv, /Metode Bayar;Penerimaan/);
  });

  it('hitungHppBaru menolak stokLama/hppLama NaN atau Infinity', () => {
    assert.throws(() => hitungHppBaru({ stokLama: NaN, hppLama: 1000, qtyMasuk: 5, hargaBeli: 1000 }));
    assert.throws(() => hitungHppBaru({ stokLama: 5, hppLama: Infinity, qtyMasuk: 5, hargaBeli: 1000 }));
    assert.throws(() => hitungHppBaru({ stokLama: 5, hppLama: -100, qtyMasuk: 5, hargaBeli: 1000 }));
  });

  it('importProduk menghormati delimiter ;, format desimal koma, dan satuan retail baru', () => {
    const rows = parseCSV('nama;hargaJual;satuan\n"Beras, Pandan Wangi";15000,00;sak');
    assert.equal(rows[1][0], 'Beras, Pandan Wangi');
    assert.equal(parseAngka('15000,00'), 15000);
    assert.equal(parseAngka('15.000,00'), 15000);
    assert.equal(rowToProduk(rows[1], { nama: 0, hargajual: 1, satuan: 2 }, 2).produk.satuan, 'sak');
  });

  it('renderESCPOS mensanitasi karakter non-ASCII dan mendukung cut=false', () => {
    assert.equal(sanitizeEscposText('Toko · Maju — Diskon… 2×Rp 5.000 → OK'), 'Toko . Maju - Diskon... 2xRp 5.000 -> OK');
    const doc = [{ type: 'text', align: 'center', content: 'Tes · Em—dash… 🚀' }];
    const withCut = renderESCPOS(doc, '58');
    const noCut = renderESCPOS(doc, '58', { cut: false });
    // Full cut sequence GS V 0 = 0x1D 0x56 0x00
    assert.deepEqual(Array.from(withCut.slice(-3)), [0x1d, 0x56, 0x00]);
    assert.notDeepEqual(Array.from(noCut.slice(-3)), [0x1d, 0x56, 0x00]);
    const decoded = new TextDecoder().decode(noCut);
    assert.ok(decoded.includes('Tes . Em-dash...'));
    assert.equal(decoded.includes('🚀'), false);
  });

  it('buildInvoiceData membedakan judul NOTA PENJUALAN vs DELIVERY ORDER', () => {
    const walkin = buildInvoiceData({ noStruk: 'TRX-1', items: [{ nama: 'A', qty: 1, hargaJualSnapshot: 5000 }], ongkir: 0 }, { nama: 'Toko' });
    assert.equal(walkin.isDelivery, false);
    assert.equal(walkin.judulDokumen, 'NOTA PENJUALAN');

    const dlv = buildInvoiceData({ noOrder: 'DO-1', tipeOrder: 'delivery', delivery: { nama: 'Budi', alamat: 'Jl. A' }, ongkir: 0 }, { nama: 'Toko' });
    assert.equal(dlv.isDelivery, true);
    assert.equal(dlv.judulDokumen, 'DELIVERY ORDER');
  });
});

describe('P0 IndexedDB Service Integration Fixes', () => {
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

  it('holdOrderService memigrasi data lama localStorage ke IndexedDB dan membersihkan localStorage', async () => {
    globalThis.localStorage.setItem('pos_held_orders_v1', JSON.stringify([
      { id: 'hld_legacy_1', seq: 1, label: 'Parkir #1', tanggal: 1700000000000, items: [{ produkId: 'p1', qty: 2, nama: 'Teh', hargaJualSnapshot: 5000, subtotal: 10000 }], totalQty: 2, totalNetto: 10000 }
    ]));

    const list = await listHeldOrders();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'hld_legacy_1');
    assert.equal(globalThis.localStorage.getItem('pos_held_orders_v1'), null);
    assert.equal(await countHeldOrders(), 1);

    const saved = await saveHeldOrder({
      items: [{ produkId: 'p2', qty: 1, nama: 'Kopi', hargaJualSnapshot: 8000, hppSnapshot: 5000, subtotal: 8000 }],
      kasir: 'Budi'
    });
    assert.equal(await countHeldOrders(), 2);

    const taken = await takeHeldOrder(saved.id);
    assert.equal(taken.id, saved.id);
    assert.equal(await countHeldOrders(), 1);

    await deleteHeldOrder('hld_legacy_1');
    assert.equal(await countHeldOrders(), 0);
    await clearHeldOrders();
  });

  it('productService menolak duplikat barcode non-kosong dan angka negatif', async () => {
    const p1 = await buatProduk({ barcode: '899001', nama: 'Gula', satuan: 'kg', hargaJual: 16000, stokMin: 2 });
    assert.ok(p1.id);
    await assert.rejects(() => buatProduk({ barcode: '899001', nama: 'Gula Lain', satuan: 'kg', hargaJual: 17000 }));
    await assert.rejects(() => buatProduk({ barcode: '899002', nama: 'Negatif', satuan: 'pcs', hargaJual: -5000 }));
    const p2 = await buatProduk({ barcode: '899003', nama: 'Tepung', satuan: 'kg', hargaJual: 12000 });
    await assert.rejects(() => updateProduk(p2.id, { barcode: '899001' }));
  });

  it('saleService memakai HPP live saat commit, hitungKembalianTunai, validasi metode, dan void sinkron deliveryOrders', async () => {
    const shift = await bukaShift({ kasir: 'Andi', modalAwal: 100000 });
    const p = await buatProduk({ barcode: '111', nama: 'Sabun', satuan: 'pcs', hargaJual: 10000, stokMin: 1 });
    await simpanBarangMasuk({ supplier: 'S1', items: [{ produkId: p.id, qty: 10, hargaBeli: 5000 }] });

    // Buat pending delivery saat HPP = 5000
    const order = await buatPendingDelivery({
      items: [{ produkId: p.id, nama: p.nama, qty: 2, hargaJualSnapshot: 10000, hppSnapshot: 5000, diskonItem: 0, subtotal: 20000 }],
      ongkir: 5000,
      delivery: { nama: 'Siti', alamat: 'Jl. Melati 1', kurir: 'Kurir Toko' },
      kasir: 'Andi'
    });

    // Barang masuk lagi sebelum pelunasan -> HPP naik menjadi (10*5000 + 10*9000)/20 = 7000
    await simpanBarangMasuk({ supplier: 'S2', items: [{ produkId: p.id, qty: 10, hargaBeli: 9000 }] });

    // Pelunasan memakai metode QRIS 15k + Tunai 15k pada tagihan 25k -> kembalian tunai 5k
    const { sale } = await lunasiPendingDelivery(order.id, {
      shiftId: shift.id,
      pembayaran: [
        { metode: 'qris', jumlah: 15000 },
        { metode: 'tunai', jumlah: 15000 }
      ],
      kasir: 'Andi'
    });
    assert.equal(sale.items[0].hppSnapshot, 7000, 'HPP wajib dibaca live saat stok keluar (INV-1)');
    assert.equal(sale.kembalian, 5000);

    // Tolak metode bayar ilegal
    await assert.rejects(() => simpanPenjualan({
      shiftId: shift.id,
      items: [{ produkId: p.id, nama: p.nama, qty: 1, hargaJualSnapshot: 10000, subtotal: 10000 }],
      pembayaran: [{ metode: 'crypto', jumlah: 10000 }],
      kasir: 'Andi'
    }));

    // Non-tunai lebih bayar -> kembalian harus 0
    const overQris = await simpanPenjualan({
      shiftId: shift.id,
      items: [{ produkId: p.id, nama: p.nama, qty: 1, hargaJualSnapshot: 10000, subtotal: 10000 }],
      pembayaran: [{ metode: 'qris', jumlah: 15000 }],
      kasir: 'Andi'
    });
    assert.equal(overQris.kembalian, 0);

    // Void penjualan hasil delivery -> deliveryOrder terkait ikut dibatalkan
    await voidPenjualan(sale.id, 'Salah alamat', 'selesai');
    const syncedOrder = await getPendingDelivery(order.id);
    assert.equal(syncedOrder.statusBayar, 'dibatalkan');
    assert.equal(syncedOrder.batal, true);
    assert.ok(syncedOrder.voidedAt);
    assert.equal((await getPenjualan(sale.id)).void, true);
  });

  it('customerService tidak menimpa pelanggan berbeda dengan nama sama tapi HP berbeda', async () => {
    const a = await upsertPelanggan({ nama: 'Budi Santoso', telepon: '08111111111', alamat: 'Jl. Satu' });
    const b = await upsertPelanggan({ nama: 'Budi Santoso', telepon: '08222222222', alamat: 'Jl. Dua' });
    assert.notEqual(a.id, b.id);

    const bulk = await importPelangganBulk([
      { nama: 'Budi Santoso', telepon: '08333333333', alamat: 'Jl. Tiga' }
    ]);
    assert.equal(bulk.baru, 1);

    const riwayatA = await getRiwayatPelanggan(a);
    assert.equal(riwayatA.jumlahOrder, 0);
  });

  it('shiftService & cashflowService berjalan atomik dan memisahkan omzetBarang vs totalPenerimaan', async () => {
    const shift = await bukaShift({ kasir: 'Rina', modalAwal: 50000 });
    await assert.rejects(() => bukaShift({ kasir: 'Lain', modalAwal: 0 }));

    await catatCashflow({ shiftId: shift.id, jenis: 'keluar', kategori: 'operasional', nominal: 10000, tunai: true, keterangan: 'Plastik' });

    const p = await buatProduk({ nama: 'Kopi', satuan: 'pcs', hargaJual: 20000 });
    await simpanBarangMasuk({ supplier: 'S', items: [{ produkId: p.id, qty: 5, hargaBeli: 10000 }] });
    await simpanPenjualan({
      shiftId: shift.id,
      items: [{ produkId: p.id, nama: p.nama, qty: 1, hargaJualSnapshot: 20000, subtotal: 20000 }],
      ongkir: 5000,
      tipeOrder: 'delivery',
      delivery: { nama: 'Dedi', alamat: 'Jl. K' },
      pembayaran: [{ metode: 'tunai', jumlah: 25000 }],
      kasir: 'Rina'
    });

    const closed = await tutupShift(shift.id, 65000);
    assert.equal(closed.status, 'closed');
    assert.equal(closed.ringkasan.omzetBarang, 20000);
    assert.equal(closed.ringkasan.totalOngkir, 5000);
    assert.equal(closed.ringkasan.totalPenerimaan, 25000);
    assert.equal(closed.selisih, 0);
    assert.equal(await getShiftTerbuka(), null);
  });

  it('reportService export/import menyertakan heldOrders, blokir saat shift open, dan clear store v2/v3', async () => {
    await saveHeldOrder({ items: [{ produkId: 'p1', nama: 'Item Hold', qty: 1, hargaJualSnapshot: 1000, subtotal: 1000 }] });
    const dump = await exportDatabase();
    assert.equal(dump.version, 4);
    assert.equal(dump.data.heldOrders.length, 1);

    // Shift terbuka harus memblokir restore
    const openSh = await bukaShift({ kasir: 'Open', modalAwal: 0 });
    await assert.rejects(() => importDatabase(dump), /shift/i);
    await tutupShift(openSh.id, 0);

    // Restore backup v1 tanpa heldOrders harus mengosongkan store heldOrders & re-seed meta default
    const v1Backup = {
      version: 1,
      exported: Date.now(),
      data: {
        products: [],
        purchases: [],
        sales: [],
        shifts: [],
        cashflow: [],
        stockMoves: [],
        meta: [{ key: 'toko', value: { nama: 'Toko V1' } }]
      }
    };
    await importDatabase(v1Backup);
    assert.equal((await getAll('heldOrders')).length, 0);
    assert.ok((await getByKey('meta', 'counterDelivery'))?.value);
  });

  it('archiveOldData mengarsipkan berdasarkan shift closed tanpa meninggalkan orphan record', async () => {
    const oldTs = Date.now() - 400 * 86400000;
    const cutoff = Date.now() - 100 * 86400000;

    await put('shifts', { id: 'sh_old', kasir: 'Lama', buka: oldTs, tutup: oldTs + 3600000, status: 'closed', modalAwal: 0 });
    await put('sales', { id: 'sal_old', noStruk: 'TRX-OLD-1', shiftId: 'sh_old', tanggal: oldTs + 1000, totalNetto: 10000, items: [], pembayaran: [] });
    await put('cashflow', { id: 'cf_old', shiftId: 'sh_old', tanggal: oldTs + 2000, jenis: 'keluar', kategori: 'operasional', nominal: 1000 });
    await put('deliveryOrders', { id: 'do_old', noOrder: 'DO-OLD-1', saleId: 'sal_old', statusBayar: 'lunas', tanggal: oldTs });

    // Shift masih open walau tanggal buka lama -> TIDAK boleh diarsipkan
    await put('shifts', { id: 'sh_open', kasir: 'Aktif', buka: oldTs, tutup: null, status: 'open', modalAwal: 0 });
    await put('sales', { id: 'sal_open', noStruk: 'TRX-OPEN-1', shiftId: 'sh_open', tanggal: oldTs + 1000, totalNetto: 5000, items: [], pembayaran: [] });

    let exportedBeforeDelete = null;
    const res = await archiveOldData(cutoff, {
      beforeDelete: async (archive) => {
        exportedBeforeDelete = archive;
        // Pastikan belum dihapus saat callback beforeDelete berjalan
        assert.equal((await getAll('sales')).length, 2);
      }
    });

    assert.ok(exportedBeforeDelete);
    assert.equal(res.deletedCounts.shifts, 1);
    assert.equal(res.deletedCounts.sales, 1);
    assert.equal(res.deletedCounts.cashflow, 1);
    assert.equal(res.deletedCounts.deliveryOrders, 1);

    const remainingSales = await getAll('sales');
    assert.deepEqual(remainingSales.map(s => s.id), ['sal_open']);
    const remainingShifts = await getAll('shifts');
    assert.deepEqual(remainingShifts.map(s => s.id), ['sh_open']);
  });
});
