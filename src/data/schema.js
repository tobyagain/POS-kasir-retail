// Schema IndexedDB v4 — satu sumber kebenaran untuk store + index
// Lihat docs/DATA-MODEL.md untuk struktur lengkap

export const DB_NAME = 'posretail';
export const DB_VERSION = 4;

// Definisi store: { name, keyPath, autoIncrement?, indexes: [{name, keyPath, unique?}] }
export const STORES = [
  {
    name: 'products',
    keyPath: 'id',
    indexes: [
      { name: 'barcode', keyPath: 'barcode', unique: false },
      { name: 'nama', keyPath: 'nama', unique: false },
      { name: 'kategori', keyPath: 'kategori', unique: false },
      { name: 'aktif', keyPath: 'aktif', unique: false }
    ]
  },
  {
    name: 'purchases',
    keyPath: 'id',
    indexes: [
      { name: 'tanggal', keyPath: 'tanggal', unique: false },
      { name: 'supplier', keyPath: 'supplier', unique: false },
      { name: 'noNota', keyPath: 'noNota', unique: false }
    ]
  },
  {
    name: 'sales',
    keyPath: 'id',
    indexes: [
      { name: 'noStruk', keyPath: 'noStruk', unique: true },
      { name: 'shiftId', keyPath: 'shiftId', unique: false },
      { name: 'tanggal', keyPath: 'tanggal', unique: false },
      { name: 'void', keyPath: 'void', unique: false },
      { name: 'tipeOrder', keyPath: 'tipeOrder', unique: false },
      { name: 'customerId', keyPath: 'customerId', unique: false }
    ]
  },
  {
    name: 'shifts',
    keyPath: 'id',
    indexes: [
      { name: 'status', keyPath: 'status', unique: false },
      { name: 'buka', keyPath: 'buka', unique: false }
    ]
  },
  {
    name: 'cashflow',
    keyPath: 'id',
    indexes: [
      { name: 'shiftId', keyPath: 'shiftId', unique: false },
      { name: 'tanggal', keyPath: 'tanggal', unique: false },
      { name: 'jenis', keyPath: 'jenis', unique: false },
      { name: 'kategori', keyPath: 'kategori', unique: false }
    ]
  },
  {
    name: 'stockMoves',
    keyPath: 'id',
    indexes: [
      { name: 'produkId', keyPath: 'produkId', unique: false },
      { name: 'tanggal', keyPath: 'tanggal', unique: false },
      { name: 'tipe', keyPath: 'tipe', unique: false },
      { name: 'produkTanggal', keyPath: ['produkId', 'tanggal'], unique: false }
    ]
  },
  {
    name: 'customers',
    keyPath: 'id',
    indexes: [
      { name: 'nama', keyPath: 'nama', unique: false },
      { name: 'telepon', keyPath: 'telepon', unique: false },
      { name: 'diubah', keyPath: 'diubah', unique: false }
    ]
  },
  {
    name: 'deliveryOrders',
    keyPath: 'id',
    indexes: [
      { name: 'statusBayar', keyPath: 'statusBayar', unique: false },
      { name: 'statusKirim', keyPath: 'statusKirim', unique: false },
      { name: 'tanggal', keyPath: 'tanggal', unique: false },
      { name: 'saleId', keyPath: 'saleId', unique: false },
      { name: 'customerId', keyPath: 'customerId', unique: false },
      { name: 'noOrder', keyPath: 'noOrder', unique: false }
    ]
  },
  {
    name: 'heldOrders',
    keyPath: 'id',
    indexes: [
      { name: 'tanggal', keyPath: 'tanggal', unique: false }
    ]
  },
  {
    name: 'returns',
    keyPath: 'id',
    indexes: [
      { name: 'tanggal', keyPath: 'tanggal', unique: false },
      { name: 'shiftId', keyPath: 'shiftId', unique: false },
      { name: 'saleId', keyPath: 'saleId', unique: false },
      { name: 'noRetur', keyPath: 'noRetur', unique: false }
    ]
  },
  {
    name: 'meta',
    keyPath: 'key'
  }
];
