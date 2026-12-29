// Unit & integration tests untuk Paket 3 (Wave 3 — Fitur Operasional Toko Sendiri)
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { installFakeGlobals } from './helpers/fakeIdb.js';
import { openDB, closeDB, getAll, getByKey } from '../src/data/db.js';
import { hitungRingkasanRetur, hitungSisaBisaDiretur } from '../src/core/returns.js';
import { hitungKoreksiPembelian } from '../src/core/hpp.js';
import { hitungNilaiAsetStok } from '../src/core/reports.js';
import { PECAHAN_RUPIAH, hitungTotalPecahan, hitungKasSistem } from '../src/core/shift.js';
import { buatProduk } from '../src/services/productService.js';
import { simpanBarangMasuk, koreksiBarangMasuk } from '../src/services/purchaseService.js';
import { bukaShift, tutupShift } from '../src/services/shiftService.js';
import { catatCashflow, listCashflow, KATEGORI_MANUAL, KATEGORI_LABEL } from '../src/services/cashflowService.js';
import { simpanPenjualan } from '../src/services/saleService.js';
import { buatReturPenjualan, getReturBySale } from '../src/services/returnService.js';
import { laporanOmzetProfit, laporanNilaiAsetStok, exportDatabase, importDatabase } from '../src/services/reportService.js';
import { invalidateCustomerCache } from '../src/services/customerService.js';

describe('Wave 3 Core Helpers', () => {
  it('hitungRingkasanRetur mendistribusikan diskonNota proporsional, cegah over-return, dan pisah layak vs rusak', () => {
    const sale = {
      id: 's1',
      noStruk: 'TRX-1',
      void: false,
      diskonNota: 10000,
      items: [
        { produkId: 'p1', nama: 'Barang A', qty: 2, hargaJualSnapshot: 25000, hppSnapshot: 15000, diskonItem: 0, subtotal: 50000 },
        { produkId: 'p2', nama: 'Barang B', qty: 1, hargaJualSnapshot: 50000, hppSnapshot: 30000, diskonItem: 0, subtotal: 50000 },
      ]
    };
    // Net per baris setelah diskon nota 10k: p1=45000 (22500/unit), p2=45000
    const r1 = hitungRingkasanRetur({
      sale,
      returnItems: [
        { produkId: 'p1', qty: 1, kondisi: 'layak' },
        { produkId: 'p2', qty: 1, kondisi: 'rusak' },
      ]
    });
    assert.equal(r1.totalQty, 2);
    assert.equal(r1.totalRefund, 67500); // 22500 + 45000
    assert.equal(r1.totalHppReturLayak, 15000);
    assert.equal(r1.totalHppReturRusak, 30000);

    // Sisa p1 tinggal 1, p2 tinggal 0
    const sisa = hitungSisaBisaDiretur(sale, [r1]);
    assert.equal(sisa[0].sisaBisaRetur, 1);
    assert.equal(sisa[1].sisaBisaRetur, 0);

    // Over-return harus ditolak
    assert.throws(() => hitungRingkasanRetur({
      sale,
      existingReturns: [r1],
      returnItems: [{ produkId: 'p1', qty: 2, kondisi: 'layak' }]
    }));
  });

  it('hitungKoreksiPembelian memulihkan HPP saat koreksi salah ketik harga beli', () => {
    // Awal stok 10 @ 10000 -> salah ketik beli 10 @ 20000 -> stok 20, hpp 15000
    // Dikoreksi menjadi beli 10 @ 12000 -> nilaiBaru = 20*15000 + 10*12000 - 10*20000 = 220000 -> hppBaru 11000
    const res = hitungKoreksiPembelian({
      stokSaatIni: 20,
      hppSaatIni: 15000,
      qtyLama: 10,
      hargaBeliLama: 20000,
      qtyBaru: 10,
      hargaBeliBaru: 12000
    });
    assert.equal(res.stokBaru, 20);
    assert.equal(res.hppBaru, 11000);
    assert.equal(res.deltaQty, 0);
  });

  it('hitungNilaiAsetStok mengabaikan non-aktif dan clamp stok minus ke 0', () => {
    const aset = hitungNilaiAsetStok([
      { aktif: true, stok: 10, hpp: 5000, hargaJual: 8000 },
      { aktif: true, stok: -3, hpp: 5000, hargaJual: 8000 },
      { aktif: false, stok: 100, hpp: 10000, hargaJual: 15000 },
    ]);
    assert.equal(aset.totalNilaiAset, 50000);
    assert.equal(aset.totalNilaiJualPotensial, 80000);
    assert.equal(aset.jumlahSkuAktif, 2);
    assert.equal(aset.jumlahSkuMinus, 1);
  });

  it('hitungTotalPecahan menjumlahkan seluruh pecahan rupiah dengan aman', () => {
    assert.ok(PECAHAN_RUPIAH.includes(100000));
    assert.ok(PECAHAN_RUPIAH.includes(100));
    assert.equal(hitungTotalPecahan({ 100000: 2, 50000: 3, 2000: 5, 500: 2 }), 361000);
    assert.equal(hitungTotalPecahan({}), 0);
  });
});

describe('Wave 3 IndexedDB Integration Tests', () => {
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

  it('buatReturPenjualan lintas shift: stok layak naik, rusak tidak, refund tunai masuk cashflow shift aktif, laporan akurat', async () => {
    const sh1 = await bukaShift({ kasir: 'Kasir 1', modalAwal: 100000 });
    const p1 = await buatProduk({ nama: 'Kaos', satuan: 'pcs', hargaJual: 50000 });
    const p2 = await buatProduk({ nama: 'Gelas', satuan: 'pcs', hargaJual: 20000 });
    await simpanBarangMasuk({
      supplier: 'Sup A',
      items: [
        { produkId: p1.id, qty: 10, hargaBeli: 30000 },
        { produkId: p2.id, qty: 10, hargaBeli: 10000 },
      ]
    });

    const sale = await simpanPenjualan({
      shiftId: sh1.id,
      items: [
        { produkId: p1.id, nama: p1.nama, qty: 2, hargaJualSnapshot: 50000, subtotal: 100000 },
        { produkId: p2.id, nama: p2.nama, qty: 1, hargaJualSnapshot: 20000, subtotal: 20000 },
      ],
      pembayaran: [{ metode: 'tunai', jumlah: 120000 }],
      kasir: 'Kasir 1'
    });
    await tutupShift(sh1.id, 220000);

    // Shift 2 dibuka hari berikutnya -> retur sebagian lintas shift
    const sh2 = await bukaShift({ kasir: 'Kasir 2', modalAwal: 100000 });
    const retur = await buatReturPenjualan({
      saleId: sale.id,
      shiftId: sh2.id,
      items: [
        { produkId: p1.id, qty: 1, kondisi: 'layak' },
        { produkId: p2.id, qty: 1, kondisi: 'rusak' },
      ],
      metodeRefund: 'tunai',
      alasan: 'Tukar & gelas pecah',
      kasir: 'Kasir 2'
    });

    assert.match(retur.noRetur, /^RET-/);
    assert.equal(retur.totalRefund, 70000);
    assert.equal((await getReturBySale(sale.id)).length, 1);

    // Stok p1 (layak): 10 - 2 + 1 = 9; Stok p2 (rusak): 10 - 1 = 9
    assert.equal((await getByKey('products', p1.id)).stok, 9);
    assert.equal((await getByKey('products', p2.id)).stok, 9);

    const moves = await getAll('stockMoves');
    assert.ok(moves.some(m => m.tipe === 'retur' && m.produkId === p1.id && m.qty === 1 && m.refNo === retur.noRetur));

    // Cashflow shift 2 otomatis tercatat retur_penjualan tunai 70k -> kasSistem = 100k - 70k = 30k
    const cfSh2 = await listCashflow({ shiftId: sh2.id });
    assert.equal(cfSh2.length, 1);
    assert.equal(cfSh2[0].kategori, 'retur_penjualan');
    assert.equal(hitungKasSistem(sh2, [], cfSh2), 30000);

    // Laporan: omzet awal 120k - retur 70k = 50k; HPP awal (60k + 10k) - HPP retur layak 30k = 40k; laba kotor = 10k; biaya operasional = 0
    const now = Date.now();
    const lap = await laporanOmzetProfit(now - 86400000, now + 86400000);
    assert.equal(lap.omzetBrutoBarang, 120000);
    assert.equal(lap.totalRetur, 70000);
    assert.equal(lap.jumlahRetur, 1);
    assert.equal(lap.omzetBarang, 50000);
    assert.equal(lap.totalHppReturLayak, 30000);
    assert.equal(lap.totalHpp, 40000);
    assert.equal(lap.labaKotor, 10000);
    assert.equal(lap.biayaOperasional, 0);
    assert.equal(lap.labaBersih, 10000);
  });

  it('koreksiBarangMasuk memperbarui stok, HPP, dan mencatat mutasi RB-YYMM-NNNN', async () => {
    const p = await buatProduk({ nama: 'Tepung', satuan: 'kg', hargaJual: 15000 });
    await simpanBarangMasuk({ supplier: 'S1', items: [{ produkId: p.id, qty: 10, hargaBeli: 10000 }] });
    const bm2 = await simpanBarangMasuk({ supplier: 'S2', items: [{ produkId: p.id, qty: 10, hargaBeli: 20000 }] });
    // Saat ini stok 20, HPP 15000

    const kor = await koreksiBarangMasuk({
      purchaseId: bm2.id,
      items: [{ produkId: p.id, qty: 6, hargaBeli: 12000 }], // retur 4 unit + koreksi harga ke 12k
      alasan: 'Retur 4 karung rusak & koreksi harga'
    });
    assert.match(kor.noKoreksi, /^RB-/);

    const updatedProduk = await getByKey('products', p.id);
    assert.equal(updatedProduk.stok, 16); // 20 - 4
    // nilaiBaru = 20*15000 + 6*12000 - 10*20000 = 172000 -> 172000 / 16 = 10750
    assert.equal(updatedProduk.hpp, 10750);

    const moves = await getAll('stockMoves');
    assert.ok(moves.some(m => m.tipe === 'retur_beli' && m.qty === -4 && m.refNo === kor.noKoreksi));
  });

  it('setor_kas memengaruhi kasSistem tanpa mengurangi laba bersih, dan laporanNilaiAsetStok akurat', async () => {
    assert.equal(KATEGORI_MANUAL.keluar.includes('retur_penjualan'), false);
    assert.equal(KATEGORI_MANUAL.keluar.includes('setor_kas'), true);
    assert.ok(KATEGORI_LABEL.setor_kas);

    const sh = await bukaShift({ kasir: 'Owner', modalAwal: 500000 });
    await catatCashflow({ shiftId: sh.id, jenis: 'keluar', kategori: 'setor_kas', nominal: 300000, tunai: true, keterangan: 'Setor brankas' });
    const cf = await listCashflow({ shiftId: sh.id });
    assert.equal(hitungKasSistem(sh, [], cf), 200000);

    const now = Date.now();
    const lap = await laporanOmzetProfit(now - 86400000, now + 86400000);
    assert.equal(lap.biayaOperasional, 0);

    const p = await buatProduk({ nama: 'Minyak', satuan: 'liter', hargaJual: 20000 });
    await simpanBarangMasuk({ supplier: 'S', items: [{ produkId: p.id, qty: 5, hargaBeli: 14000 }] });
    const aset = await laporanNilaiAsetStok();
    assert.equal(aset.totalNilaiAset, 70000);
    assert.equal(aset.totalNilaiJualPotensial, 100000);
  });

  it('exportDatabase/importDatabase v4 menyertakan store returns', async () => {
    const sh = await bukaShift({ kasir: 'Owner', modalAwal: 0 });
    const p = await buatProduk({ nama: 'Item', satuan: 'pcs', hargaJual: 10000 });
    await simpanBarangMasuk({ supplier: 'S', items: [{ produkId: p.id, qty: 5, hargaBeli: 6000 }] });
    const sale = await simpanPenjualan({
      shiftId: sh.id,
      items: [{ produkId: p.id, nama: p.nama, qty: 1, hargaJualSnapshot: 10000, subtotal: 10000 }],
      pembayaran: [{ metode: 'tunai', jumlah: 10000 }],
      kasir: 'Owner'
    });
    await buatReturPenjualan({ saleId: sale.id, shiftId: sh.id, items: [{ produkId: p.id, qty: 1, kondisi: 'layak' }], metodeRefund: 'tunai', kasir: 'Owner' });
    await tutupShift(sh.id, 0);

    const dump = await exportDatabase();
    assert.equal(dump.version, 4);
    assert.equal(dump.data.returns.length, 1);

    await importDatabase(dump);
    assert.equal((await getAll('returns')).length, 1);
  });
});
