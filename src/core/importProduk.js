// Import produk dari CSV — logika murni, tanpa DOM/IndexedDB.
// CSV hasil export Excel Indonesia memakai delimiter ';', negara lain ','.
// Parser auto-detect delimiter dari baris header.

// Deteksi delimiter: hitung kandidat di luar tanda kutip pada baris header
export function detectDelimiter(headerLine) {
  const line = String(headerLine ?? '');
  let semicolons = 0;
  let commas = 0;
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (c === ';') semicolons++;
      else if (c === ',') commas++;
    }
  }
  return semicolons >= commas ? ';' : ',';
}

// Parse CSV teks -> array of array string. Hormati delimiter terdeteksi, quoted field & escaped quote ("").
export function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  // Normalisasi line ending + hapus UTF-8 BOM jika ada (umum dari Excel)
  const src = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const firstNonEmpty = src.split('\n').find(line => line.trim() !== '') || '';
  const delimiter = detectDelimiter(firstNonEmpty);

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += c;
      }
    } else {
      if (c === '"') inQuotes = true;
      else if (c === delimiter) { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else field += c;
    }
  }
  // Field terakhir
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

// Kolom yang dikenali (header case-insensitive, terima alias)
const KOLOM = {
  barcode: ['barcode', 'kode', 'kodebarang', 'kode_bar', 'sku'],
  nama: ['nama', 'namaproduk', 'nama_produk', 'produk'],
  kategori: ['kategori', 'category', 'kelompok'],
  satuan: ['satuan', 'unit', 'uom'],
  hargajual: ['hargajual', 'harga_jual', 'harga', 'jual'],
  stokmin: ['stokmin', 'stok_min', 'minstok', 'min'],
  hpp: ['hpp', 'hargabeli', 'harga_beli', 'modal', 'buyprice', 'buy_price'],
  stok: ['stok', 'stock', 'qty', 'stokawal', 'stok_awal'],
};

function normalizeHeader(h) {
  return h.trim().toLowerCase().replace(/[\s\-_]/g, '');
}

// Map header -> index kolom. Return null kalau kolom wajib (nama, hargajual) tidak ada.
export function mapHeader(headerRow) {
  const map = {};
  headerRow.forEach((h, i) => {
    const norm = normalizeHeader(h);
    for (const [key, aliases] of Object.entries(KOLOM)) {
      if (aliases.includes(norm)) { map[key] = i; break; }
    }
  });
  if (map.nama === undefined || map.hargajual === undefined) return null;
  return map;
}

// Parse angka rupiah integer dari string: terima "15000", "15.000", "Rp 15.000",
// "15000,00", "15.000,00" (desimal Indonesia), serta "15,000.00" (desimal internasional).
export function parseAngka(str) {
  const raw = String(str ?? '').trim();
  if (!raw) return 0;

  // Ambil bagian numerik (angka, titik, koma) tanpa simbol mata uang/spasi
  const cleaned = raw.replace(/[^0-9.,]/g, '');
  if (!cleaned) return 0;

  const hasDot = cleaned.includes('.');
  const hasComma = cleaned.includes(',');
  let normalized;

  if (hasDot && hasComma) {
    // Separator terakhir adalah desimal, sisanya ribuan
    const lastDot = cleaned.lastIndexOf('.');
    const lastComma = cleaned.lastIndexOf(',');
    if (lastComma > lastDot) {
      // Format Indonesia: 15.000,00 -> 15000.00
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      // Format internasional: 15,000.00 -> 15000.00
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    // Jika cocok pola ribuan murni (mis. 15,000 atau 1,500,000), hapus koma; selainnya anggap desimal Indonesia (15000,00)
    if (/^\d{1,3}(,\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/,/g, '');
    } else {
      normalized = cleaned.replace(',', '.');
    }
  } else if (hasDot) {
    // Jika cocok pola ribuan Indonesia (mis. 15.000 atau 1.500.000), hapus titik; selainnya anggap desimal (15000.00)
    if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/\./g, '');
    } else {
      normalized = cleaned;
    }
  } else {
    normalized = cleaned;
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

export const SATUAN_VALID = [
  'pcs', 'box', 'dus', 'kg', 'liter',
  'pack', 'pak', 'lusin', 'renteng', 'sachet',
  'botol', 'roll', 'meter', 'gram', 'sak',
  'strip', 'kaleng', 'galon', 'ikat'
];

// Konversi baris CSV -> objek produk. Return { produk } atau { error }.
export function rowToProduk(row, colMap, lineNo) {
  const get = (key) => colMap[key] !== undefined ? (row[colMap[key]] ?? '').trim() : '';

  const nama = get('nama');
  if (!nama) return { error: `Baris ${lineNo}: nama kosong` };

  const hargaJual = parseAngka(get('hargajual'));
  if (hargaJual <= 0) return { error: `Baris ${lineNo}: harga jual tidak valid ("${get('hargajual')}")` };

  let satuan = get('satuan').toLowerCase() || 'pcs';
  if (!SATUAN_VALID.includes(satuan)) satuan = 'pcs';

  const produk = {
    barcode: get('barcode'),
    nama,
    kategori: get('kategori'),
    satuan,
    hargaJual,
    stokMin: parseAngka(get('stokmin')) || 10,
  };
  if (colMap.hpp !== undefined) produk.hpp = parseAngka(get('hpp'));
  if (colMap.stok !== undefined) produk.stok = parseAngka(get('stok'));

  return { produk };
}

// Parse seluruh teks CSV -> { produkList, errors, skipped, hasSaldoAwal }
export function parseImportProduk(text) {
  const rows = parseCSV(text).filter(r => r.some(f => f.trim() !== ''));
  if (rows.length < 2) return { produkList: [], errors: ['File kosong atau hanya header'], skipped: 0, hasSaldoAwal: false };

  const colMap = mapHeader(rows[0]);
  if (!colMap) {
    return {
      produkList: [],
      errors: ['Header tidak dikenali. Wajib ada kolom "nama" dan "hargaJual". Download template untuk contoh.'],
      skipped: 0,
      hasSaldoAwal: false
    };
  }

  const produkList = [];
  const errors = [];
  let skipped = 0;

  for (let i = 1; i < rows.length; i++) {
    const result = rowToProduk(rows[i], colMap, i + 1);
    if (result.error) { errors.push(result.error); skipped++; }
    else produkList.push(result.produk);
  }

  return {
    produkList,
    errors,
    skipped,
    hasSaldoAwal: colMap.hpp !== undefined || colMap.stok !== undefined
  };
}

// Template CSV untuk di-download user (delimiter ';' sesuai Excel Indonesia)
export const TEMPLATE_CSV =
  'barcode;nama;kategori;satuan;hargaJual;stokMin\n' +
  '8991002100013;Indomie Goreng;Makanan;pcs;3500;20\n' +
  '8996001600018;Aqua 600ml;Minuman;pcs;4000;24\n' +
  ';Kopi Kapal Api Sachet;Minuman;pcs;1500;50\n';

/**
 * Sarankan SKU numerik berikutnya berdasarkan SKU angka tertinggi di katalog.
 */
export function suggestNextNumericSku(produkList = []) {
  let max = 0;
  for (const p of produkList) {
    const code = String(p?.barcode || '').trim();
    if (/^\d+$/.test(code)) {
      const n = parseInt(code, 10);
      if (Number.isSafeInteger(n) && n > max) max = n;
    }
  }
  return max > 0 ? String(max + 1) : '1001';
}
