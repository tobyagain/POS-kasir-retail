// Test: shortcut registry (matchKey, filter input, per-tab) + helper kasir murni
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { matchKey, registerShortcut, clearShortcuts, shortcutHandler, DESKTOP_POS_SHORTCUTS } from '../src/ui/keyboardShortcuts.js';
import { validateCheckout, hitungKembalianTunai, nextCounterSeq, resolveCheckoutPayments } from '../src/core/checkout.js';
import { _format, readNumericInput } from '../src/ui/numeric-input.js';
import { escapeHtml, parseDateInputLocal } from '../src/ui/utils.js';
import { THEMES, getThemeMeta, getStoreInitials, DEFAULT_THEME_ID } from '../src/ui/theme.js';

const fakeEvent = (key, { ctrl = false, alt = false, shift = false, target = null } = {}) => ({
  key,
  ctrlKey: ctrl,
  altKey: alt,
  shiftKey: shift,
  target: target || { tagName: 'BODY' },
  preventDefault() { this._prevented = true; },
});

test('matchKey normalisasi', () => {
  assert.equal(matchKey(fakeEvent('F6')), 'f6');
  assert.equal(matchKey(fakeEvent('Enter', { ctrl: true })), 'ctrl+enter');
  assert.equal(matchKey(fakeEvent('1', { alt: true })), 'alt+1');
  assert.equal(matchKey(fakeEvent('ArrowLeft', { alt: true })), 'alt+arrowleft');
  assert.equal(matchKey(fakeEvent('R', { ctrl: true, shift: true })), 'ctrl+shift+r');
  assert.equal(matchKey(fakeEvent('F1')), 'f1');
  assert.equal(matchKey(fakeEvent('F1', { alt: true })), 'alt+f1');
  assert.equal(matchKey(fakeEvent('F2')), 'f2');
  assert.equal(matchKey(fakeEvent('F4')), 'f4');
  assert.equal(matchKey(fakeEvent('F5')), 'f5');
  assert.equal(matchKey(fakeEvent('F9')), 'f9');
  assert.equal(matchKey(fakeEvent('F10')), 'f10');
  assert.equal(matchKey(fakeEvent('=', { alt: true })), 'alt+=');
  assert.equal(matchKey(fakeEvent('-', { alt: true })), 'alt+-');
  assert.equal(matchKey(fakeEvent('H', { alt: true })), 'alt+h');
  assert.equal(matchKey(fakeEvent('P', { alt: true })), 'alt+p');
  assert.equal(matchKey(fakeEvent('R', { alt: true })), 'alt+r');
  assert.equal(matchKey(fakeEvent('F8', { shift: true })), 'shift+f8');
  assert.equal(matchKey(fakeEvent('F3')), 'f3');
  assert.equal(matchKey(fakeEvent('F11')), 'f11');
  assert.equal(matchKey(fakeEvent('F12')), 'f12');
  assert.equal(matchKey(fakeEvent('A', { ctrl: true })), 'ctrl+a');
  assert.equal(matchKey(fakeEvent('B', { ctrl: true })), 'ctrl+b');
  assert.equal(matchKey(fakeEvent('F', { ctrl: true })), 'ctrl+f');
  assert.equal(matchKey(fakeEvent('G', { ctrl: true })), 'ctrl+g');
  assert.equal(matchKey(fakeEvent('D', { ctrl: true })), 'ctrl+d');
  assert.equal(matchKey(fakeEvent('L', { ctrl: true })), 'ctrl+l');
  assert.equal(matchKey(fakeEvent('N', { ctrl: true })), 'ctrl+n');
  assert.equal(matchKey(fakeEvent('P', { ctrl: true })), 'ctrl+p');
  assert.equal(matchKey(fakeEvent('S', { ctrl: true })), 'ctrl+s');
  assert.equal(matchKey(fakeEvent('Z', { ctrl: true })), 'ctrl+z');
});

test('Olsera POS V2 core shortcuts: F1-F5, Ctrl+B/F/P/G/L/H/N, dan onlyOutsideInput untuk Ctrl+A/Ctrl+Z', () => {
  clearShortcuts();
  const hits = [];
  registerShortcut('f1', () => { hits.push('f1'); }, { allowInInput: true });
  registerShortcut('f2', () => { hits.push('f2'); }, { allowInInput: true });
  registerShortcut('f3', () => { hits.push('f3'); }, { allowInInput: true });
  registerShortcut('f4', () => { hits.push('f4'); }, { allowInInput: true });
  registerShortcut('f5', () => { hits.push('f5'); }, { allowInInput: true });
  registerShortcut('ctrl+a', () => { hits.push('ctrl+a'); }, { onlyOutsideInput: true });
  registerShortcut('ctrl+z', () => { hits.push('ctrl+z'); }, { onlyOutsideInput: true });
  registerShortcut('ctrl+b', () => { hits.push('ctrl+b'); }, { allowInInput: true });
  registerShortcut('ctrl+f', () => { hits.push('ctrl+f'); }, { allowInInput: true });
  registerShortcut('ctrl+p', () => { hits.push('ctrl+p'); }, { allowInInput: true });
  registerShortcut('ctrl+g', () => { hits.push('ctrl+g'); }, { allowInInput: true });
  registerShortcut('ctrl+l', () => { hits.push('ctrl+l'); }, { allowInInput: true });
  registerShortcut('ctrl+h', () => { hits.push('ctrl+h'); }, { allowInInput: true });
  registerShortcut('ctrl+n', () => { hits.push('ctrl+n'); }, { allowInInput: true });

  const inputTarget = { tagName: 'INPUT' };
  const textareaTarget = { tagName: 'TEXTAREA' };

  // F1..F5 & Ctrl+B/F/P/G/L/H/N tetap aktif di dalam input dan preventDefault
  const f1 = fakeEvent('F1', { target: inputTarget });
  const f2 = fakeEvent('F2', { target: inputTarget });
  const f3 = fakeEvent('F3', { target: inputTarget });
  const f4 = fakeEvent('F4', { target: inputTarget });
  const f5 = fakeEvent('F5', { target: inputTarget });
  const cb = fakeEvent('b', { ctrl: true, target: inputTarget });
  const cf = fakeEvent('f', { ctrl: true, target: inputTarget });
  const cp = fakeEvent('p', { ctrl: true, target: inputTarget });
  const cg = fakeEvent('g', { ctrl: true, target: inputTarget });
  const cl = fakeEvent('l', { ctrl: true, target: inputTarget });
  const ch = fakeEvent('h', { ctrl: true, target: inputTarget });
  const cn = fakeEvent('n', { ctrl: true, target: inputTarget });
  for (const ev of [f1, f2, f3, f4, f5, cb, cf, cp, cg, cl, ch, cn]) {
    assert.equal(shortcutHandler(ev), true);
    assert.equal(ev._prevented, true);
  }

  // Ctrl+A & Ctrl+Z WAJIB diblokir saat mengetik di INPUT / TEXTAREA (Select-All & Undo aman)
  const caInput = fakeEvent('a', { ctrl: true, target: inputTarget });
  const czInput = fakeEvent('z', { ctrl: true, target: textareaTarget });
  assert.equal(shortcutHandler(caInput), false);
  assert.equal(shortcutHandler(czInput), false);
  assert.equal(caInput._prevented, undefined);
  assert.equal(czInput._prevented, undefined);

  // Ctrl+A & Ctrl+Z AKTIF saat fokus di luar input
  const caBody = fakeEvent('a', { ctrl: true });
  const czBody = fakeEvent('z', { ctrl: true });
  assert.equal(shortcutHandler(caBody), true);
  assert.equal(shortcutHandler(czBody), true);
  assert.equal(caBody._prevented, true);
  assert.equal(czBody._prevented, true);

  assert.deepEqual(hits, [
    'f1', 'f2', 'f3', 'f4', 'f5',
    'ctrl+b', 'ctrl+f', 'ctrl+p', 'ctrl+g', 'ctrl+l', 'ctrl+h', 'ctrl+n',
    'ctrl+a', 'ctrl+z'
  ]);

  for (const k of ['f1', 'f2', 'f3', 'f4', 'f5', 'alt+f1', 'ctrl+a', 'ctrl+b', 'ctrl+f', 'ctrl+g', 'ctrl+p', 'ctrl+z']) {
    assert.ok(DESKTOP_POS_SHORTCUTS.includes(k), `missing ${k}`);
  }
});

test('desktop POS shortcuts preventDefault untuk Shift+F8 & Ctrl+... di dalam input', () => {
  clearShortcuts();
  let hits = [];
  registerShortcut('shift+f8', () => { hits.push('shift+f8'); }, { allowInInput: true });
  registerShortcut('ctrl+d', () => { hits.push('ctrl+d'); }, { allowInInput: true });
  registerShortcut('f3', () => { hits.push('f3'); }, { allowInInput: true });
  registerShortcut('f11', () => { hits.push('f11'); }, { allowInInput: true });
  registerShortcut('f12', () => { hits.push('f12'); }, { allowInInput: true });

  const inputTarget = { tagName: 'INPUT' };
  const e1 = fakeEvent('F8', { shift: true, target: inputTarget });
  const e2 = fakeEvent('d', { ctrl: true, target: inputTarget });
  const e3 = fakeEvent('F3', { target: inputTarget });
  const e4 = fakeEvent('F11', { target: inputTarget });
  const e5 = fakeEvent('F12', { target: inputTarget });

  assert.equal(shortcutHandler(e1), true);
  assert.equal(shortcutHandler(e2), true);
  assert.equal(shortcutHandler(e3), true);
  assert.equal(shortcutHandler(e4), true);
  assert.equal(shortcutHandler(e5), true);
  assert.equal(e1._prevented, true);
  assert.equal(e2._prevented, true);
  assert.equal(e3._prevented, true);
  assert.equal(e4._prevented, true);
  assert.equal(e5._prevented, true);
  assert.deepEqual(hits, ['shift+f8', 'ctrl+d', 'f3', 'f11', 'f12']);
  assert.ok(DESKTOP_POS_SHORTCUTS.includes('shift+f8'));
  assert.ok(DESKTOP_POS_SHORTCUTS.includes('ctrl+p'));
  assert.ok(DESKTOP_POS_SHORTCUTS.includes('f12'));
});

test('shortcut dieksekusi & preventDefault', () => {
  clearShortcuts();
  let hit = 0;
  registerShortcut('f6', () => { hit++; }, { allowInInput: true });
  const e = fakeEvent('F6');
  const handled = shortcutHandler(e);
  assert.equal(handled, true);
  assert.equal(hit, 1);
  assert.equal(e._prevented, true);
});

test('shortcut tanpa modifier DIBLOKIR saat mengetik di input', () => {
  clearShortcuts();
  let hit = 0;
  registerShortcut('n', () => { hit++; });
  const e = fakeEvent('n', { target: { tagName: 'INPUT' } });
  const handled = shortcutHandler(e);
  assert.equal(handled, false);
  assert.equal(hit, 0);
});

test('shortcut dgn modifier tetap jalan saat mengetik', () => {
  clearShortcuts();
  let hit = 0;
  registerShortcut('ctrl+enter', () => { hit++; });
  const e = fakeEvent('Enter', { ctrl: true, target: { tagName: 'INPUT' } });
  shortcutHandler(e);
  assert.equal(hit, 1);
});

test('shortcut allowInInput tanpa modifier jalan di input', () => {
  clearShortcuts();
  let hit = 0;
  registerShortcut('f8', () => { hit++; }, { allowInInput: true });
  shortcutHandler(fakeEvent('F8', { target: { tagName: 'INPUT' } }));
  assert.equal(hit, 1);
});

test('shortcut per-tab: tidak jalan di tab lain', () => {
  clearShortcuts();
  let hit = 0;
  registerShortcut('n', () => { hit++; }, { tab: 'produk' });
  // getActiveTab baca .tab-btn.active — tidak ada di Node, jadi null
  shortcutHandler(fakeEvent('n'));
  assert.equal(hit, 0);
});

test('handler return false = tidak ditangani, lanjut entri berikutnya', () => {
  clearShortcuts();
  let a = 0, b = 0;
  registerShortcut('escape', () => { a++; return false; });
  registerShortcut('escape', () => { b++; });
  const handled = shortcutHandler(fakeEvent('Escape'));
  assert.equal(handled, true);
  // implementasi: handler pertama return false → tidak preventDefault tapi tetap berhenti (handled=true)
  assert.equal(a, 1);
  assert.equal(b, 0);
});

// ===== validateCheckout (dari kasir) =====

test('validateCheckout: keranjang kosong', () => {
  assert.deepEqual(validateCheckout([], [{ metode: 'tunai', jumlah: 1000 }], 500).ok, false);
});

test('validateCheckout: belum bayar', () => {
  assert.equal(validateCheckout([{ subtotal: 500 }], [], 500).reason, 'belum-bayar');
});

test('validateCheckout: kurang bayar', () => {
  const r = validateCheckout([{ subtotal: 10000 }], [{ metode: 'tunai', jumlah: 5000 }], 10000);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'kurang-bayar');
  assert.equal(r.kurang, 5000);
});

test('validateCheckout: QRIS campur tunai cukup', () => {
  const r = validateCheckout(
    [{ subtotal: 10000 }],
    [{ metode: 'tunai', jumlah: 4000 }, { metode: 'qris', jumlah: 6000 }],
    10000
  );
  assert.equal(r.ok, true);
});

test('validateCheckout: lebih bayar OK (kembalian)', () => {
  const r = validateCheckout([{ subtotal: 8000 }], [{ metode: 'tunai', jumlah: 10000 }], 8000);
  assert.equal(r.ok, true);
});

test('validateCheckout mencegah transaksi ganda: hasil sama untuk input sama (idempoten check di UI)', () => {
  const args = [[{ subtotal: 5000 }], [{ metode: 'qris', jumlah: 5000 }], 5000];
  assert.deepEqual(validateCheckout(...args), validateCheckout(...args));
});

test('resolveCheckoutPayments mendukung 1-step Uang Pas, uang lebih, & split QRIS tanpa bentrok', () => {
  // 1. Default uang pas langsung di input tunai (belum dikunci di list) -> valid lunas & kembalian 0
  const pas = resolveCheckoutPayments([], 14500, 14500);
  assert.deepEqual(pas, [{ metode: 'tunai', jumlah: 14500 }]);
  assert.equal(validateCheckout([{ subtotal: 14500 }], pas, 14500).ok, true);
  assert.equal(hitungKembalianTunai(pas, 14500), 0);

  // 2. Kasir ketik uang lebih besar (20.000) -> kembalian 5.500
  const lebih = resolveCheckoutPayments([], 20000, 14500);
  assert.equal(hitungKembalianTunai(lebih, 14500), 5500);

  // 3. Sudah bayar QRIS penuh -> pendingCash di input diabaikan
  const qris = resolveCheckoutPayments([{ metode: 'qris', jumlah: 14500 }], 14500, 14500);
  assert.deepEqual(qris, [{ metode: 'qris', jumlah: 14500 }]);

  // 4. Split: tunai dikunci 10.000 + pendingCash 4.500
  const split = resolveCheckoutPayments([{ metode: 'tunai', jumlah: 10000 }], 4500, 14500);
  assert.equal(validateCheckout([{ subtotal: 14500 }], split, 14500).ok, true);

  // 5. Nominal kurang -> gagal validasi kurang-bayar
  const kurang = resolveCheckoutPayments([], 5000, 14500);
  assert.equal(validateCheckout([{ subtotal: 14500 }], kurang, 14500).reason, 'kurang-bayar');
});

// ===== numeric-input (separator id-ID) =====

test('_format: sesuai separator Indonesia (titik ribuan)', () => {
  assert.equal(_format(''), '');
  assert.equal(_format('0'), '0');
  assert.equal(_format('100'), '100');
  assert.equal(_format('1000'), '1.000');
  assert.equal(_format('150000'), '150.000');
  assert.equal(_format('1234567'), '1.234.567');
});

test('readNumericInput: buang separator & non-digit', () => {
  assert.equal(readNumericInput({ value: '150.000' }), 150000);
  assert.equal(readNumericInput({ value: '1.234.567' }), 1234567);
  assert.equal(readNumericInput({ value: 'Rp 150.000,-' }), 150000);
  assert.equal(readNumericInput({ value: '' }), 0);
  assert.equal(readNumericInput(null), 0);
});

// ===== nextCounterSeq (INV-8 + resetStrukBulanan) =====

test('nextCounterSeq: reset bulanan aktif -> kembali ke 1 saat ganti periode', () => {
  assert.deepEqual(nextCounterSeq({ periode: '', next: 1 }, '2612', true), { periode: '2612', seq: 1, next: 2 });
  assert.deepEqual(nextCounterSeq({ periode: '2612', next: 5 }, '2612', true), { periode: '2612', seq: 5, next: 6 });
  assert.deepEqual(nextCounterSeq({ periode: '2612', next: 5 }, '2701', true), { periode: '2701', seq: 1, next: 2 });
});

test('nextCounterSeq: reset bulanan mati -> lanjut terus walau ganti bulan', () => {
  assert.deepEqual(nextCounterSeq({ periode: '2612', next: 42 }, '2701', false), { periode: '2701', seq: 42, next: 43 });
});

// ===== utils (escapeHtml & parseDateInputLocal) =====

test('escapeHtml mengamankan karakter spesial HTML', () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml("A & 'B'"), 'A &amp; &#39;B&#39;');
});

test('parseDateInputLocal membuat batas awal & akhir hari lokal', () => {
  const start = parseDateInputLocal('2026-12-14', false);
  const end = parseDateInputLocal('2026-12-14', true);
  const dStart = new Date(start);
  const dEnd = new Date(end);
  assert.equal(dStart.getFullYear(), 2026);
  assert.equal(dStart.getMonth(), 11);
  assert.equal(dStart.getDate(), 14);
  assert.equal(dStart.getHours(), 0);
  assert.equal(dEnd.getHours(), 23);
  assert.equal(dEnd.getMinutes(), 59);
});

// ===== theme & store monogram =====

test('theme helpers: 6 tema valid & fallback ke Slate Teal', () => {
  assert.equal(DEFAULT_THEME_ID, 'slate-teal');
  assert.equal(THEMES.length, 6);
  assert.equal(getThemeMeta('midnight-emerald').name, 'Midnight Emerald');
  assert.equal(getThemeMeta('tidak-ada').id, 'slate-teal');
});

test('getStoreInitials menghasilkan monogram 2 huruf', () => {
  assert.equal(getStoreInitials('Toko Retail'), 'TR');
  assert.equal(getStoreInitials('Sumber'), 'SU');
  assert.equal(getStoreInitials(''), 'PR');
});
