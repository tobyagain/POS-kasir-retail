// customerService — manajemen pelanggan (auto-save & autocomplete delivery)
import { getAll, getByKey, put, transaction, generateId } from '../data/db.js';

function normalizeDigits(telp) {
  return String(telp || '').replace(/\D/g, '');
}

/** Daftar semua pelanggan, urut diubah terbaru dulu. */
export async function listPelanggan() {
  const rows = await getAll('customers');
  return rows.sort((a, b) => (b.diubah || 0) - (a.diubah || 0));
}

/** Cari pelanggan case-insensitive pada nama, telepon, atau alamat. */
export async function cariPelanggan(query, limit = 10) {
  const rows = await listPelanggan();
  const q = String(query || '').trim().toLowerCase();
  if (!q) return rows.slice(0, limit);

  const qDigits = normalizeDigits(q);
  const isPhoneLike = qDigits.length >= 3 && qDigits === q.replace(/[\s\-+()]/g, '');

  return rows
    .filter(c => {
      const nama = String(c.nama || '').toLowerCase();
      const telepon = String(c.telepon || '').toLowerCase();
      const alamat = String(c.alamat || '').toLowerCase();
      if (nama.includes(q) || telepon.includes(q) || alamat.includes(q)) return true;
      if (isPhoneLike && normalizeDigits(c.telepon).includes(qDigits)) return true;
      return false;
    })
    .slice(0, limit);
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
    const existing = byPhone || all.find(c => String(c.nama || '').trim().toLowerCase() === namaLower);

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

  for (const c of all) {
    const digits = normalizeDigits(c.telepon);
    if (digits) byPhone.set(digits, c);
    const nameKey = String(c.nama || '').trim().toLowerCase();
    if (nameKey) byName.set(nameKey, c);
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

    const existing = (telpDigits && byPhone.get(telpDigits)) || byName.get(namaLower) || null;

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

    // Perbarui index in-memory agar duplikat dalam batch yang sama ikut ter-merge
    if (telpDigits) byPhone.set(telpDigits, record);
    byName.set(namaLower, record);
    toSave.push(record);
  }

  if (toSave.length > 0) {
    await transaction(['customers'], 'readwrite', (stores) => {
      const store = stores.customers;
      for (const rec of toSave) {
        store.put(rec);
      }
    });
  }

  return { total: records.length, baru, diperbarui, dilewati };
}
