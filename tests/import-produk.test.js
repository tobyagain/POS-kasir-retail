// Test: import produk CSV parser
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

import {
  detectDelimiter, parseCSV, mapHeader, parseAngka, rowToProduk, parseImportProduk, TEMPLATE_CSV, suggestNextNumericSku
} from '../src/core/importProduk.js';

test('detectDelimiter: titik koma untuk Excel Indonesia', () => {
  assert.equal(detectDelimiter('a;b;c'), ';');
  assert.equal(detectDelimiter('a,b,c'), ',');
  assert.equal(detectDelimiter('nama;hargaJual'), ';');
});

test('parseCSV: baris sederhana delimiter ;', () => {
  const rows = parseCSV('a;b;c\n1;2;3');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1', '2', '3']]);
});

test('parseCSV: quoted field dengan delimiter di dalam', () => {
  const rows = parseCSV('nama;harga\n"Indomie; Goreng";3500');
  assert.deepEqual(rows, [['nama', 'harga'], ['Indomie; Goreng', '3500']]);
});

test('parseCSV: escaped quote di dalam quoted field', () => {
  const rows = parseCSV('nama\n"Kopi ""Special"" Sachet"');
  assert.deepEqual(rows, [['nama'], ['Kopi "Special" Sachet']]);
});

test('parseCSV: CRLF line ending (Windows Excel)', () => {
  const rows = parseCSV('a;b\r\n1;2\r\n3;4');
  assert.deepEqual(rows, [['a', 'b'], ['1', '2'], ['3', '4']]);
});

test('mapHeader: kenali kolom standar & alias', () => {
  const map = mapHeader(['barcode', 'nama', 'kategori', 'satuan', 'hargaJual', 'stokMin']);
  assert.equal(map.nama, 1);
  assert.equal(map.hargajual, 4);
  assert.equal(map.stokmin, 5);
});

test('mapHeader: kolom wajib hilang -> null', () => {
  assert.equal(mapHeader(['barcode', 'kategori']), null);
  assert.equal(mapHeader(['nama']), null); // tanpa hargaJual
});

test('parseCSV: hormati delimiter ; meski nama mengandung koma', () => {
  const rows = parseCSV('nama;harga\nBeras, Premium 5kg;75000');
  assert.deepEqual(rows, [['nama', 'harga'], ['Beras, Premium 5kg', '75000']]);
});

test('parseAngka: terima format ribuan & desimal Indonesia tanpa kali 100', () => {
  assert.equal(parseAngka('15000'), 15000);
  assert.equal(parseAngka('15.000'), 15000);
  assert.equal(parseAngka('15000,00'), 15000);
  assert.equal(parseAngka('15.000,00'), 15000);
  assert.equal(parseAngka('15,000.00'), 15000);
  assert.equal(parseAngka('Rp 15.000'), 15000);
  assert.equal(parseAngka(''), 0);
  assert.equal(parseAngka('abc'), 0);
});

test('rowToProduk: baris valid', () => {
  const colMap = { barcode: 0, nama: 1, kategori: 2, satuan: 3, hargajual: 4, stokmin: 5 };
  const { produk, error } = rowToProduk(['899', 'Indomie', 'Makanan', 'pcs', '3.500', '20'], colMap, 2);
  assert.equal(error, undefined);
  assert.equal(produk.nama, 'Indomie');
  assert.equal(produk.hargaJual, 3500);
  assert.equal(produk.stokMin, 20);
});

test('rowToProduk: nama kosong -> error', () => {
  const colMap = { nama: 0, hargajual: 1 };
  const { error } = rowToProduk(['', '3500'], colMap, 2);
  assert.match(error, /nama kosong/);
});

test('rowToProduk: harga 0 -> error', () => {
  const colMap = { nama: 0, hargajual: 1 };
  const { error } = rowToProduk(['Indomie', '0'], colMap, 2);
  assert.match(error, /harga jual tidak valid/);
});

test('rowToProduk: satuan retail baru (pack/lusin/renteng) diterima, satuan asing fallback pcs', () => {
  const colMap = { nama: 0, hargajual: 1, satuan: 2 };
  assert.equal(rowToProduk(['Indomie', '3500', 'pack'], colMap, 2).produk.satuan, 'pack');
  assert.equal(rowToProduk(['Pulpen', '12000', 'lusin'], colMap, 2).produk.satuan, 'lusin');
  assert.equal(rowToProduk(['Kopi', '10000', 'renteng'], colMap, 2).produk.satuan, 'renteng');
  assert.equal(rowToProduk(['Beras', '50000', 'karung'], colMap, 2).produk.satuan, 'pcs');
});

test('parseImportProduk: template CSV menghasilkan 3 produk', () => {
  const { produkList, errors, skipped } = parseImportProduk(TEMPLATE_CSV);
  assert.equal(produkList.length, 3);
  assert.equal(errors.length, 0);
  assert.equal(skipped, 0);
  assert.equal(produkList[0].nama, 'Indomie Goreng');
  assert.equal(produkList[0].hargaJual, 3500);
  assert.equal(produkList[2].barcode, ''); // barcode boleh kosong
});

test('parseImportProduk: file kosong', () => {
  const { errors } = parseImportProduk('');
  assert.equal(errors.length, 1);
});

test('parseImportProduk: header salah', () => {
  const { errors } = parseImportProduk('foo;bar\n1;2');
  assert.match(errors[0], /Header tidak dikenali/);
});

test('parseImportProduk: baris invalid di-skip, valid tetap masuk', () => {
  const csv = 'nama;hargaJual\nIndomie;3500\n;9999\nAqua;4000';
  const { produkList, errors, skipped } = parseImportProduk(csv);
  assert.equal(produkList.length, 2);
  assert.equal(skipped, 1);
  assert.equal(errors.length, 1);
});

test('parseImportProduk: dukung UTF-8 BOM dan kolom saldo awal hpp & stok', () => {
  const csv = '\uFEFFbarcode;nama;kategori;satuan;hargaJual;stokMin;hpp;stok\n464;Rama Jumbo 40;KANTONG KRESEK;pcs;27000;1;23000;1';
  const { produkList, errors, hasSaldoAwal } = parseImportProduk(csv);
  assert.equal(errors.length, 0);
  assert.equal(hasSaldoAwal, true);
  assert.equal(produkList[0].barcode, '464');
  assert.equal(produkList[0].hpp, 23000);
  assert.equal(produkList[0].stok, 1);
});

test('parseImportProduk: file docs/olsera-produk-migrasi.csv terbaca lengkap 382 item tanpa error', (t) => {
  const csvPath = join(__dirname, '..', 'docs', 'olsera-produk-migrasi.csv');
  if (!existsSync(csvPath)) {
    t.skip('file migrasi lokal di-gitignore');
    return;
  }
  const text = readFileSync(csvPath, 'utf8');
  const { produkList, errors, skipped, hasSaldoAwal } = parseImportProduk(text);
  assert.equal(errors.length, 0);
  assert.equal(skipped, 0);
  assert.equal(hasSaldoAwal, true);
  assert.equal(produkList.length, 382);
  assert.ok(produkList.every(p => p.barcode && p.hargaJual > 0 && p.hpp >= 1 && p.stok >= 0));
  assert.equal(new Set(produkList.map(p => p.barcode)).size, 382);
});

test('suggestNextNumericSku memilih angka SKU tertinggi + 1 dan fallback 1001', () => {
  assert.equal(suggestNextNumericSku([]), '1001');
  assert.equal(suggestNextNumericSku([{ barcode: 'ABC-9' }]), '1001');
  assert.equal(suggestNextNumericSku([{ barcode: '215' }, { barcode: '7118' }, { barcode: 'SKU-9999' }]), '7119');
});
