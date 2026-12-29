// shiftService — buka/tutup shift, hitung kas sistem (INV-4)
import { getByKey, getByIndex, transaction, generateId } from '../data/db.js';
import { hitungKasSistem, hitungSelisih, ringkasanPerMetode } from '../core/shift.js';
import { omzetBarang, totalOngkir } from '../core/reports.js';

// Buka shift baru (atomik dalam 1 transaksi readwrite)
export async function bukaShift({ kasir, modalAwal }) {
  const cleanKasir = String(kasir ?? '').trim();
  modalAwal = Number(modalAwal);
  if (!cleanKasir || !Number.isSafeInteger(modalAwal) || modalAwal < 0) {
    throw new Error('Kasir dan modal awal harus valid');
  }

  let shift = null;
  await transaction(['shifts'], 'readwrite', (stores, tx) => {
    const openReq = stores.shifts.index('status').getAll('open');
    openReq.onerror = () => tx.abort();
    openReq.onsuccess = () => {
      const openShifts = Array.isArray(openReq.result) ? openReq.result : [];
      if (openShifts.length > 0) {
        tx._abortError = new Error('Masih ada shift terbuka. Tutup dulu sebelum buka baru.');
        tx.abort();
        return;
      }

      shift = {
        id: generateId('shf'),
        kasir: cleanKasir,
        status: 'open',
        buka: Date.now(),
        tutup: null,
        modalAwal,
        kasFisik: null,
        kasSistem: null,
        selisih: null,
        ringkasan: null
      };

      stores.shifts.put(shift);
    };
  });

  return shift;
}

// Tutup shift — atomik dalam 1 transaksi readwrite atas shifts + sales + cashflow (INV-4)
export async function tutupShift(shiftId, kasFisik) {
  if (!shiftId) throw new Error('Shift tidak ditemukan');

  kasFisik = Number(kasFisik);
  if (!Number.isSafeInteger(kasFisik) || kasFisik < 0) {
    throw new Error('Kas fisik harus bilangan bulat rupiah >= 0');
  }

  let closedShift = null;
  await transaction(['shifts', 'sales', 'cashflow'], 'readwrite', (stores, tx) => {
    const shiftReq = stores.shifts.get(shiftId);
    shiftReq.onerror = () => tx.abort();
    shiftReq.onsuccess = () => {
      const shift = shiftReq.result;
      if (!shift) {
        tx._abortError = new Error('Shift tidak ditemukan');
        tx.abort();
        return;
      }
      if (shift.status === 'closed') {
        tx._abortError = new Error('Shift sudah ditutup');
        tx.abort();
        return;
      }

      const salesReq = stores.sales.index('shiftId').getAll(shiftId);
      salesReq.onerror = () => tx.abort();
      salesReq.onsuccess = () => {
        const salesAll = Array.isArray(salesReq.result) ? salesReq.result : [];
        const sales = salesAll.filter(s => !s.void);

        const cfReq = stores.cashflow.index('shiftId').getAll(shiftId);
        cfReq.onerror = () => tx.abort();
        cfReq.onsuccess = () => {
          const cashflow = Array.isArray(cfReq.result) ? cfReq.result : [];

          // Hitung kas sistem (INV-4)
          const kasSistem = hitungKasSistem(shift, salesAll, cashflow);
          const selisih = hitungSelisih(kasFisik, kasSistem);

          // Ringkasan per metode bayar memakai alokasi netto (kembalian hanya potong tunai)
          const metodeCounts = {};
          const perMetode = ringkasanPerMetode(sales);
          for (const [metode, total] of Object.entries(perMetode)) {
            metodeCounts[metode] = {
              count: sales.filter(s => !s.void && (s.pembayaran || []).some(p => p.metode === metode)).length,
              total
            };
          }

          const omzetBarangVal = omzetBarang(sales);
          const totalOngkirVal = totalOngkir(sales);
          const totalPenerimaanVal = sales.reduce((sum, s) => sum + Number(s.totalNetto || 0), 0);

          closedShift = {
            ...shift,
            status: 'closed',
            tutup: Date.now(),
            kasFisik,
            kasSistem,
            selisih,
            ringkasan: {
              totalTransaksi: sales.length,
              omzet: omzetBarangVal,
              omzetBarang: omzetBarangVal,
              totalOngkir: totalOngkirVal,
              totalPenerimaan: totalPenerimaanVal,
              perMetode: metodeCounts
            }
          };

          stores.shifts.put(closedShift);
        };
      };
    };
  });

  return closedShift;
}

// Get shift terbuka (null jika tidak ada)
export async function getShiftTerbuka() {
  const open = await getByIndex('shifts', 'status', 'open');
  return open[0] || null;
}

// List shifts
export async function listShifts({ limit = 20 } = {}) {
  const { getAll } = await import('../data/db.js');
  const shifts = await getAll('shifts');
  return shifts
    .sort((a, b) => b.buka - a.buka)
    .slice(0, limit);
}

// Get satu shift
export async function getShift(id) {
  return getByKey('shifts', id);
}
