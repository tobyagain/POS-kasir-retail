// stockService — opname, mutasi, query
import { getByKey, getByIndex, transaction, generateId } from '../data/db.js';

// Opname stok — koreksi stok fisik vs sistem (INV-6)
export async function opnameStok(produkId, stokFisik, catatan) {
  const fisik = Number(stokFisik);
  if (!Number.isSafeInteger(fisik) || fisik < 0) {
    throw new Error('Stok fisik harus bilangan bulat >= 0');
  }
  const now = Date.now();

  return transaction(['products', 'stockMoves'], 'readwrite', (stores, tx) => {
    const prodReq = stores.products.get(produkId);
    prodReq.onerror = () => tx.abort();
    prodReq.onsuccess = () => {
      const produk = prodReq.result;
      if (!produk) {
        tx._abortError = new Error('Produk tidak ditemukan');
        tx.abort();
        return;
      }

      const stokSistem = produk.stok;
      const selisih = fisik - stokSistem;

      if (selisih === 0) return; // tidak ada koreksi

      produk.stok = fisik;
      produk.diubah = now;
      stores.products.put(produk);

      // Catat mutasi opname (INV-6)
      const move = {
        id: generateId('stk'),
        produkId: produk.id,
        tanggal: now,
        tipe: 'opname',
        qty: selisih,
        saldoSesudah: fisik,
        refId: null,
        refNo: '',
        catatan: String(catatan || '').trim() || `Opname: sistem ${stokSistem} → fisik ${fisik}`
      };
      stores.stockMoves.put(move);
    };
  });
}

// Riwayat mutasi stok produk
export async function riwayatMutasi(produkId, { limit = 50 } = {}) {
  const moves = await getByIndex('stockMoves', 'produkId', produkId);
  return moves
    .sort((a, b) => b.tanggal - a.tanggal)
    .slice(0, limit);
}

// List produk stok menipis (stok <= stokMin)
export async function produkMenurun() {
  const { getAll } = await import('../data/db.js');
  const produk = await getAll('products');
  return produk
    .filter(p => p.aktif && p.stok <= p.stokMin)
    .sort((a, b) => a.stok - b.stok);
}
