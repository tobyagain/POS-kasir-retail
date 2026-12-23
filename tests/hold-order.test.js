import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_HELD_ORDERS,
  validateHoldCandidate,
  createHeldOrder,
  addHeldOrder,
  removeHeldOrder
} from '../src/core/holdOrder.js';

test('validateHoldCandidate menolak keranjang kosong atau bukan array', () => {
  assert.deepEqual(validateHoldCandidate([]), { ok: false, reason: 'keranjang-kosong' });
  assert.deepEqual(validateHoldCandidate(null), { ok: false, reason: 'keranjang-kosong' });
  assert.deepEqual(validateHoldCandidate(undefined), { ok: false, reason: 'keranjang-kosong' });
  assert.deepEqual(validateHoldCandidate([{ produkId: 'p1', qty: 1 }]), { ok: true });
});

test('createHeldOrder untuk walk-in memakai label Parkir #N dan menghitung total', () => {
  const items = [
    { produkId: 'p1', nama: 'Bambu BESAR', qty: 2, hargaJualSnapshot: 15000, hppSnapshot: 10000, diskonItem: 1000, subtotal: 29000 },
    { produkId: 'p2', nama: '18oz TipTop', qty: 1, hargaJualSnapshot: 12000, hppSnapshot: 8000, diskonItem: 0, subtotal: 12000 }
  ];

  const order = createHeldOrder({
    items,
    diskonNota: 3000,
    deliveryForm: null,
    kasir: 'Budi',
    now: 1700000000000,
    seq: 2
  });

  assert.equal(order.id, 'hld_1700000000000_2');
  assert.equal(order.seq, 2);
  assert.equal(order.label, 'Parkir #2');
  assert.equal(order.tanggal, 1700000000000);
  assert.equal(order.totalQty, 3);
  assert.equal(order.subtotalBarang, 41000);
  assert.equal(order.diskonNota, 3000);
  assert.equal(order.ongkir, 0);
  assert.equal(order.totalNetto, 38000);
  assert.equal(order.deliveryForm, null);
  assert.equal(order.kasir, 'Budi');

  // Pastikan clone tidak ikut termutasi jika array/item asal berubah
  items[0].qty = 99;
  assert.equal(order.items[0].qty, 2);
});

test('createHeldOrder untuk delivery memakai nama pelanggan sebagai label dan menambahkan ongkir', () => {
  const deliveryForm = {
    customerId: 'cust_1',
    nama: '  Ibu Siti  ',
    telepon: '08123456789',
    alamat: 'Jl. Mawar No. 10',
    kurir: 'Kurir Toko',
    catatan: 'Pagar hijau',
    ongkir: 10000
  };
  const items = [
    { produkId: 'p1', nama: 'Gula 1kg', qty: 2, hargaJualSnapshot: 18000, hppSnapshot: 14000, diskonItem: 0, subtotal: 36000 }
  ];

  const order = createHeldOrder({
    items,
    diskonNota: 5000,
    deliveryForm,
    kasir: 'Ani',
    now: 1700000001000,
    seq: 1
  });

  assert.equal(order.label, 'Ibu Siti');
  assert.equal(order.ongkir, 10000);
  assert.equal(order.subtotalBarang, 36000);
  assert.equal(order.totalNetto, 41000); // 36000 - 5000 + 10000
  assert.deepEqual(order.deliveryForm, {
    customerId: 'cust_1',
    nama: '  Ibu Siti  ',
    telepon: '08123456789',
    alamat: 'Jl. Mawar No. 10',
    kurir: 'Kurir Toko',
    catatan: 'Pagar hijau',
    ongkir: 10000
  });

  // Mutasi objek asal tidak mempengaruhi order yang diparkir
  deliveryForm.nama = 'Berubah';
  deliveryForm.ongkir = 99999;
  assert.equal(order.deliveryForm.nama, '  Ibu Siti  ');
  assert.equal(order.deliveryForm.ongkir, 10000);
});

test('createHeldOrder meng-clamp totalNetto minimum ongkir bila diskon melebihi subtotal', () => {
  const order = createHeldOrder({
    items: [{ produkId: 'p1', nama: 'Air', qty: 1, hargaJualSnapshot: 5000, hppSnapshot: 3000, diskonItem: 0, subtotal: 5000 }],
    diskonNota: 20000,
    deliveryForm: { nama: '', ongkir: 7000 },
    now: 1000,
    seq: 3
  });

  assert.equal(order.label, 'Parkir #3');
  assert.equal(order.totalNetto, 7000);
});

test('createHeldOrder melempar error jika keranjang kosong', () => {
  assert.throws(() => createHeldOrder({ items: [], now: 1000, seq: 1 }));
});

test('addHeldOrder menaruh terbaru di atas, tidak memutasi list lama, dan membatasi max 30', () => {
  const initial = [{ id: 'hld_1_1', label: 'Parkir #1' }];
  const added = addHeldOrder(initial, { id: 'hld_2_2', label: 'Parkir #2' });

  assert.equal(initial.length, 1);
  assert.deepEqual(added.map(o => o.id), ['hld_2_2', 'hld_1_1']);

  // Dedupe jika id sama masuk ulang
  const deduped = addHeldOrder(added, { id: 'hld_1_1', label: 'Parkir #1 updated' });
  assert.deepEqual(deduped.map(o => o.id), ['hld_1_1', 'hld_2_2']);
  assert.equal(deduped[0].label, 'Parkir #1 updated');

  // Batas maksimum 30
  let many = [];
  for (let i = 1; i <= MAX_HELD_ORDERS + 5; i++) {
    many = addHeldOrder(many, { id: `hld_${i}`, label: `Parkir #${i}` });
  }
  assert.equal(many.length, MAX_HELD_ORDERS);
  assert.equal(many[0].id, `hld_${MAX_HELD_ORDERS + 5}`);
});

test('removeHeldOrder menghapus order berdasarkan id tanpa memutasi list asal', () => {
  const list = [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
    { id: 'c', label: 'C' }
  ];
  const next = removeHeldOrder(list, 'b');

  assert.equal(list.length, 3);
  assert.deepEqual(next.map(o => o.id), ['a', 'c']);
  assert.deepEqual(removeHeldOrder(list, 'tidak-ada').map(o => o.id), ['a', 'b', 'c']);
});
