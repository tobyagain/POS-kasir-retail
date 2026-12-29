// customerService — manajemen pelanggan (auto-save & autocomplete delivery)
import { getAll, getByKey, getByIndex, put, deleteByKey, transaction, generateId } from '../data/db.js';

function normalizeDigits(telp) {
  return String(telp || '').replace(/\D/g, '');
}

// Cache in-memory untuk mempercepat pencarian 2.792+ pelanggan (< 5ms di CPU 2-core)
let pelangganCache = null;

/** Kosongkan cache pelanggan agar pembacaan berikutnya memuat ulang dari IndexedDB. */
export function invalidateCustomerCache() {
  pelangganCache = null;
}

function decorateCustomer(c) {
  const nama = String(c?.nama || '');
  const telepon = String(c?.telepon || '');
  const alamat = String(c?.alamat || '');
  return {
    ...c,
    _searchKey: `${nama} ${telepon} ${alamat}`.toLowerCase(),
    _phoneDigits: normalizeDigits(telepon)
  };
}

async function getPelangganCache() {
  if (pelangganCache !== null) return pelangganCache;
  const rows = await getAll('customers');
  rows.sort((a, b) => (b.diubah || 0) - (a.diubah || 0));
  pelangganCache = rows.map(decorateCustomer);
  return pelangganCache;
}

/** Daftar semua pelanggan, urut diubah terbaru dulu (dari cache jika tersedia). */
export async function listPelanggan() {
  const cache = await getPelangganCache();
  return cache.slice();
}

/** Cari pelanggan case-insensitive pada nama, telepon, atau alamat (early-exit di limit). */
export async function cariPelanggan(query, limit = 15) {
  const cache = await getPelangganCache();
  const max = Number.isInteger(limit) && limit > 0 ? limit : 15;
  const q = String(query || '').trim().toLowerCase();
  if (!q) return cache.slice(0, max);

  const qDigits = normalizeDigits(q);
  const isPhoneLike = qDigits.length >= 3 && qDigits === q.replace(/[\s\-+()]/g, '');
  const tokens = !isPhoneLike && q.includes(' ') ? q.split(/\s+/).filter(Boolean) : null;

  const results = [];
  for (let i = 0; i < cache.length; i++) {
    const c = cache[i];
    const searchKey = c._searchKey;
    let matched = searchKey.includes(q);
    if (!matched && isPhoneLike && c._phoneDigits.includes(qDigits)) {
      matched = true;
    } else if (!matched && tokens) {
      matched = tokens.every(t => searchKey.includes(t));
    }
    if (matched) {
      results.push(c);
      if (results.length >= max) break;
    }
  }
  return results;
}

/**
 * Tambah atau perbarui pelanggan.
 * Jika `id` diberikan, update record tersebut.
 * Jika tanpa `id`, cocokkan berdasarkan nomor telepon (angka saja jika non-empty)
 * lalu nama exact lowercase; jika ketemu update, jika tidak buat baru.
 */
export async function upsertPelanggan({ id, nama, telepon = '', alamat = '', catatan = '' }) {
  const namaTrim = String(nama || '').trim();
  const alamatTrim = String(alamat || '').trim();
  const teleponTrim = String(telepon || '').trim();
  const catatanTrim = String(catatan || '').trim();

  if (!namaTrim) throw new Error('Nama pelanggan wajib diisi');
  if (!alamatTrim) throw new Error('Alamat pengiriman wajib diisi');

  const now = Date.now();
  let record;

  if (id) {
    const existing = await getByKey('customers', id);
    record = existing
      ? {
          ...existing,
          nama: namaTrim,
          telepon: teleponTrim,
          alamat: alamatTrim,
          catatan: catatanTrim,
          diubah: now
        }
      : {
          id,
          nama: namaTrim,
          telepon: teleponTrim,
          alamat: alamatTrim,
          catatan: catatanTrim,
          dibuat: now,
          diubah: now
        };
  } else {
    const all = await getAll('customers');
    const telpDigits = normalizeDigits(teleponTrim);
    const namaLower = namaTrim.toLowerCase();

    const byPhone = telpDigits
      ? all.find(c => normalizeDigits(c.telepon) === telpDigits)
      : null;
    // Jangan timpa pelanggan lain bernama sama jika keduanya punya nomor telepon berbeda
    const byName = !byPhone
      ? all.find(c => {
          if (String(c.nama || '').trim().toLowerCase() !== namaLower) return false;
          const existingDigits = normalizeDigits(c.telepon);
          return !telpDigits || !existingDigits;
        })
      : null;
    const existing = byPhone || byName || null;

    record = existing
      ? {
          ...existing,
          nama: namaTrim,
          telepon: teleponTrim || String(existing.telepon || '').trim(),
          alamat: alamatTrim,
          catatan: catatanTrim || String(existing.catatan || '').trim(),
          diubah: now
        }
      : {
          id: generateId('cus'),
          nama: namaTrim,
          telepon: teleponTrim,
          alamat: alamatTrim,
          catatan: catatanTrim,
          dibuat: now,
          diubah: now
        };
  }

  await put('customers', record);
  invalidateCustomerCache();
  return record;
}

/**
 * Import banyak pelanggan sekaligus (upsert efisien dalam 1 transaksi).
 * Cocokkan berdasarkan digit telepon (jika non-empty), lalu nama exact lowercase.
 * Alamat kosong / '-' tidak menimpa alamat lengkap yang sudah tersimpan.
 */
export async function importPelangganBulk(records) {
  if (!Array.isArray(records) || records.length === 0) {
    return { total: 0, baru: 0, diperbarui: 0, dilewati: 0 };
  }

  const all = await getAll('customers');
  const byPhone = new Map();
  const byName = new Map();

  const registerByName = (nameKey, rec) => {
    if (!nameKey) return;
    let bucket = byName.get(nameKey);
    if (!bucket) {
      bucket = [];
      byName.set(nameKey, bucket);
    }
    const idx = bucket.findIndex(item => item.id === rec.id);
    if (idx >= 0) bucket[idx] = rec;
    else bucket.push(rec);
  };

  for (const c of all) {
    const digits = normalizeDigits(c.telepon);
    if (digits) byPhone.set(digits, c);
    const nameKey = String(c.nama || '').trim().toLowerCase();
    registerByName(nameKey, c);
  }

  const now = Date.now();
  const toSave = [];
  let baru = 0;
  let diperbarui = 0;
  let dilewati = 0;

  for (const rec of records) {
    const namaTrim = String(rec?.nama || '').trim();
    if (!namaTrim) {
      dilewati++;
      continue;
    }

    const teleponTrim = String(rec?.telepon || '').trim();
    const telpDigits = normalizeDigits(teleponTrim);
    const namaLower = namaTrim.toLowerCase();
    const rawAlamat = String(rec?.alamat || '').trim();
    const alamatTrim = rawAlamat || '-';
    const catatanTrim = String(rec?.catatan || '').trim();

    let existing = (telpDigits && byPhone.get(telpDigits)) || null;
    if (!existing) {
      const candidates = byName.get(namaLower) || [];
      existing = candidates.find(c => {
        const existingDigits = normalizeDigits(c.telepon);
        return !telpDigits || !existingDigits;
      }) || null;
    }

    let record;
    if (existing) {
      const existingAlamat = String(existing.alamat || '').trim();
      const nextAlamat =
        (alamatTrim === '-' && existingAlamat && existingAlamat !== '-')
          ? existingAlamat
          : alamatTrim;
      const nextTelepon = teleponTrim || String(existing.telepon || '').trim();
      const nextCatatan = catatanTrim || String(existing.catatan || '').trim();

      record = {
        ...existing,
        nama: namaTrim,
        telepon: nextTelepon,
        alamat: nextAlamat,
        catatan: nextCatatan,
        diubah: now
      };
      diperbarui++;
    } else {
      record = {
        id: generateId('cus'),
        nama: namaTrim,
        telepon: teleponTrim,
        alamat: alamatTrim,
        catatan: catatanTrim,
        dibuat: now,
        diubah: now
      };
      baru++;
    }

    // Perbarui index in-memory agar duplikat dalam batch yang sama ikut ter-merge secara aman
    const recordDigits = normalizeDigits(record.telepon);
    if (recordDigits) byPhone.set(recordDigits, record);
    registerByName(namaLower, record);
    toSave.push(record);
  }

  if (toSave.length > 0) {
    await transaction(['customers'], 'readwrite', (stores) => {
      const store = stores.customers;
      for (const rec of toSave) {
        store.put(rec);
      }
    });
    invalidateCustomerCache();
  }

  return { total: records.length, baru, diperbarui, dilewati };
}

/** Hapus pelanggan berdasarkan ID dan kosongkan cache. */
export async function hapusPelanggan(id) {
  if (!id) throw new Error('ID pelanggan wajib diisi');
  await deleteByKey('customers', id);
  invalidateCustomerCache();
}

/**
 * Ambil riwayat transaksi (sales lunas non-void & pending delivery aktif) untuk satu pelanggan.
 * Menerima objek pelanggan atau `customerId` string; memakai query index (tanpa full-scan `sales` walk-in).
 */
export async function getRiwayatPelanggan(customerOrId) {
  let customer = customerOrId;
  if (typeof customerOrId === 'string') {
    const idTrim = customerOrId.trim();
    customer = idTrim ? (await getByKey('customers', idTrim)) || { id: idTrim } : null;
  }
  if (!customer || typeof customer !== 'object') {
    return {
      sales: [],
      pendingOrders: [],
      totalBelanja: 0,
      jumlahOrder: 0,
      lastOrder: null
    };
  }

  const customerId = customer.id || null;
  const customerPhoneDigits = normalizeDigits(customer.telepon);
  const hasPhoneMatch = customerPhoneDigits.length >= 7;
  const customerNamaLower = String(customer.nama || '').trim().toLowerCase();

  // Query via index: sales.customerId + sales.tipeOrder='delivery' (untuk data legacy sebelum top-level customerId)
  // dan deliveryOrders.customerId + deliveryOrders.statusBayar='belum_bayar'
  const [salesByCustomerId, deliverySales, ordersByCustomerId, unpaidOrders] = await Promise.all([
    customerId ? getByIndex('sales', 'customerId', customerId) : Promise.resolve([]),
    getByIndex('sales', 'tipeOrder', 'delivery'),
    customerId ? getByIndex('deliveryOrders', 'customerId', customerId) : Promise.resolve([]),
    getByIndex('deliveryOrders', 'statusBayar', 'belum_bayar')
  ]);

  const salesById = new Map();
  for (const s of [...(salesByCustomerId || []), ...(deliverySales || [])]) {
    if (s && s.id && !salesById.has(s.id)) {
      salesById.set(s.id, s);
    }
  }

  const ordersById = new Map();
  for (const o of [...(ordersByCustomerId || []), ...(unpaidOrders || [])]) {
    if (o && o.id && !ordersById.has(o.id)) {
      ordersById.set(o.id, o);
    }
  }

  const matchesCustomer = (record) => {
    if (customerId && record?.customerId === customerId) return true;
    const d = record?.delivery;
    if (!d) return false;
    if (customerId && d.customerId === customerId) return true;
    if (hasPhoneMatch && normalizeDigits(d.telepon) === customerPhoneDigits) return true;
    if (customerNamaLower && String(d.nama || '').trim().toLowerCase() === customerNamaLower) return true;
    return false;
  };

  const sales = Array.from(salesById.values())
    .filter(s => !s.void && matchesCustomer(s))
    .sort((a, b) => (b.tanggal || 0) - (a.tanggal || 0));

  const pendingOrders = Array.from(ordersById.values())
    .filter(o => o.statusBayar === 'belum_bayar' && !o.batal && matchesCustomer(o))
    .sort((a, b) => (b.tanggal || 0) - (a.tanggal || 0));

  const totalBelanja = sales.reduce((sum, s) => sum + (Number(s.totalNetto) || 0), 0);
  const jumlahOrder = sales.length;

  const latestSale = sales[0] || null;
  const latestPending = pendingOrders[0] || null;
  let lastOrder = null;
  if (latestSale && latestPending) {
    lastOrder = (latestSale.tanggal || 0) >= (latestPending.tanggal || 0) ? latestSale : latestPending;
  } else {
    lastOrder = latestSale || latestPending || null;
  }

  return {
    sales,
    pendingOrders,
    totalBelanja,
    jumlahOrder,
    lastOrder
  };
}
