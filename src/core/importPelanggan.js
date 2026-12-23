// Import pelanggan dari JSON / CSV / TSV — logika murni, tanpa DOM/IndexedDB.

const ALIAS = {
  nama: ['nama', 'name', 'customer', 'pelanggan', 'nama pelanggan', 'customer name'],
  telepon: [
    'telepon', 'telp', 'phone', 'hp', 'no hp', 'no. hp',
    'wa', 'whatsapp', 'mobile', 'no telp', 'phone number'
  ],
  alamat: ['alamat', 'address', 'alamat lengkap', 'shipping address'],
  kota: ['kota', 'city', 'kabupaten', 'kecamatan', 'district', 'subdistrict', 'provinsi', 'province'],
  catatan: ['catatan', 'notes', 'note', 'keterangan', 'email']
};

function stripBom(text) {
  return String(text ?? '').replace(/^\uFEFF/, '');
}

function normalizeHeader(h) {
  return String(h ?? '')
    .trim()
    .toLowerCase()
    .replace(/[._\-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function matchAliasKey(header) {
  const norm = normalizeHeader(header);
  if (!norm) return null;
  for (const [key, aliases] of Object.entries(ALIAS)) {
    for (const alias of aliases) {
      if (norm === normalizeHeader(alias)) return key;
    }
  }
  return null;
}

/** Deteksi delimiter CSV/TSV (';', ',', atau '\t') dari baris header. */
export function detectDelimiterPelanggan(headerLine) {
  const line = String(headerLine ?? '');
  const counts = { ';': 0, ',': 0, '\t': 0 };
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
    } else if (!inQuotes && (c === ';' || c === ',' || c === '\t')) {
      counts[c]++;
    }
  }

  if (counts['\t'] > counts[';'] && counts['\t'] > counts[',']) return '\t';
  if (counts[';'] > counts[',']) return ';';
  if (counts[','] > counts[';']) return ',';
  if (counts[';'] > 0) return ';';
  return ',';
}

/** Parse CSV/TSV dengan delimiter tertentu; dukung quoted field & escaped quote (""). */
export function parseDelimitedText(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const src = stripBom(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function gabungUnik(parts, separator = ', ') {
  const out = [];
  const seen = new Set();
  for (const part of parts) {
    const clean = String(part ?? '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.join(separator);
}

function buildRecord({ nama, telepon, alamatParts, kotaParts, catatanParts }) {
  const namaTrim = String(nama ?? '').trim();
  if (!namaTrim) {
    return { error: 'Nama pelanggan kosong' };
  }

  const teleponTrim = String(telepon ?? '').trim();
  const baseAlamat = gabungUnik(alamatParts, ', ');
  const kotaJoined = gabungUnik(kotaParts, ', ');

  let alamatFinal = baseAlamat;
  if (kotaJoined) {
    if (!alamatFinal) {
      alamatFinal = kotaJoined;
    } else if (!alamatFinal.toLowerCase().includes(kotaJoined.toLowerCase())) {
      const missingKota = kotaParts
        .map(k => String(k ?? '').trim())
        .filter(k => k && !alamatFinal.toLowerCase().includes(k.toLowerCase()));
      const uniqMissing = gabungUnik(missingKota, ', ');
      if (uniqMissing) alamatFinal = `${alamatFinal}, ${uniqMissing}`;
    }
  }

  if (!alamatFinal) alamatFinal = '-';

  const catatanFinal = gabungUnik(catatanParts, ' | ');

  return {
    record: {
      nama: namaTrim,
      telepon: teleponTrim,
      alamat: alamatFinal,
      catatan: catatanFinal
    }
  };
}

function parseJsonPelanggan(src) {
  let parsed;
  try {
    parsed = JSON.parse(src);
  } catch (err) {
    return { valid: [], errors: [{ row: 0, reason: `Format JSON tidak valid: ${err.message}` }] };
  }

  let items = null;
  if (Array.isArray(parsed)) items = parsed;
  else if (parsed && Array.isArray(parsed.customers)) items = parsed.customers;
  else if (parsed && Array.isArray(parsed.data)) items = parsed.data;

  if (!items) {
    return {
      valid: [],
      errors: [{ row: 0, reason: 'JSON harus berupa array pelanggan atau objek dengan properti "customers" / "data".' }]
    };
  }

  const valid = [];
  const errors = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const rowNo = i + 1;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push({ row: rowNo, reason: 'Baris data bukan objek pelanggan' });
      continue;
    }

    let nama = '';
    let telepon = '';
    const alamatParts = [];
    const kotaParts = [];
    const catatanParts = [];

    for (const [k, v] of Object.entries(item)) {
      const fieldKey = matchAliasKey(k);
      if (!fieldKey) continue;
      const val = v == null ? '' : String(v).trim();
      if (!val) continue;

      if (fieldKey === 'nama' && !nama) nama = val;
      else if (fieldKey === 'telepon' && !telepon) telepon = val;
      else if (fieldKey === 'alamat') alamatParts.push(val);
      else if (fieldKey === 'kota') kotaParts.push(val);
      else if (fieldKey === 'catatan') catatanParts.push(val);
    }

    const res = buildRecord({ nama, telepon, alamatParts, kotaParts, catatanParts });
    if (res.error) errors.push({ row: rowNo, reason: res.error });
    else valid.push(res.record);
  }

  return { valid, errors };
}

function mapCsvHeader(headerRow) {
  const map = {
    nama: null,
    telepon: null,
    alamat: [],
    kota: [],
    catatan: []
  };

  headerRow.forEach((h, idx) => {
    const key = matchAliasKey(h);
    if (!key) return;
    if (key === 'nama' && map.nama === null) map.nama = idx;
    else if (key === 'telepon' && map.telepon === null) map.telepon = idx;
    else if (key === 'alamat') map.alamat.push(idx);
    else if (key === 'kota') map.kota.push(idx);
    else if (key === 'catatan') map.catatan.push(idx);
  });

  return map;
}

function parseCsvPelanggan(src) {
  const rawLines = src.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const firstNonEmpty = rawLines.find(line => line.trim() !== '');
  if (!firstNonEmpty) {
    return { valid: [], errors: [{ row: 0, reason: 'File kosong' }] };
  }

  const delimiter = detectDelimiterPelanggan(firstNonEmpty);
  const allRows = parseDelimitedText(src, delimiter);

  // Simpan nomor baris asli (1-based) sambil lewati baris kosong
  const nonEmpty = [];
  for (let i = 0; i < allRows.length; i++) {
    if (allRows[i].some(cell => String(cell ?? '').trim() !== '')) {
      nonEmpty.push({ rowNo: i + 1, cols: allRows[i] });
    }
  }

  if (nonEmpty.length < 2) {
    return { valid: [], errors: [{ row: 0, reason: 'File kosong atau hanya berisi header' }] };
  }

  const colMap = mapCsvHeader(nonEmpty[0].cols);
  if (colMap.nama === null) {
    return {
      valid: [],
      errors: [{
        row: nonEmpty[0].rowNo,
        reason: 'Header kolom nama pelanggan tidak dikenali (contoh: nama, name, customer, pelanggan).'
      }]
    };
  }

  const valid = [];
  const errors = [];

  for (let i = 1; i < nonEmpty.length; i++) {
    const { rowNo, cols } = nonEmpty[i];
    const getAt = (idx) => (idx !== null && idx !== undefined ? String(cols[idx] ?? '').trim() : '');

    const res = buildRecord({
      nama: getAt(colMap.nama),
      telepon: getAt(colMap.telepon),
      alamatParts: colMap.alamat.map(getAt),
      kotaParts: colMap.kota.map(getAt),
      catatanParts: colMap.catatan.map(getAt)
    });

    if (res.error) errors.push({ row: rowNo, reason: res.error });
    else valid.push(res.record);
  }

  return { valid, errors };
}

/**
 * Parse file import pelanggan (JSON / CSV / TSV).
 * @param {string} rawText
 * @param {string} [filename='']
 * @returns {{ valid: Array<{ nama: string, telepon: string, alamat: string, catatan: string }>, errors: Array<{ row: number, reason: string }> }}
 */
export function parseImportPelanggan(rawText, filename = '') {
  const src = stripBom(rawText);
  const trimmed = src.trim();
  if (!trimmed) {
    return { valid: [], errors: [{ row: 0, reason: 'File kosong' }] };
  }

  const isJson =
    trimmed.startsWith('[') ||
    trimmed.startsWith('{') ||
    String(filename || '').trim().toLowerCase().endsWith('.json');

  if (isJson) {
    return parseJsonPelanggan(trimmed);
  }
  return parseCsvPelanggan(src);
}
