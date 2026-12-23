// desktopBridge.js — Adapter aman untuk fitur native Tauri v2 (.exe) dengan fallback browser/PWA

function getTauriInvoke() {
  if (typeof window === 'undefined') return null;
  if (typeof window.__TAURI__?.core?.invoke === 'function') {
    return window.__TAURI__.core.invoke;
  }
  if (typeof window.__TAURI_INTERNALS__?.invoke === 'function') {
    return window.__TAURI_INTERNALS__.invoke;
  }
  return null;
}

export function isDesktopApp() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__?.core?.invoke);
}

async function invokeTauri(cmd, args = {}) {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Fitur ini hanya tersedia di aplikasi desktop (.exe) POS Retail UMKM.');
  }
  return invoke(cmd, args);
}

/**
 * Gabungkan beberapa chunk byte ESC/POS (mis. renderESCPOS(...) + openDrawer()) menjadi satu Uint8Array.
 */
export function concatEscposBytes(...chunks) {
  const normalized = [];
  let totalLength = 0;

  for (const chunk of chunks) {
    if (!chunk) continue;
    let bytes;
    if (chunk instanceof Uint8Array) {
      bytes = chunk;
    } else if (Array.isArray(chunk)) {
      bytes = Uint8Array.from(chunk);
    } else if (chunk instanceof ArrayBuffer) {
      bytes = new Uint8Array(chunk);
    } else {
      throw new TypeError('Chunk ESC/POS harus berupa Uint8Array, array angka, atau ArrayBuffer.');
    }
    if (bytes.length > 0) {
      normalized.push(bytes);
      totalLength += bytes.length;
    }
  }

  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of normalized) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

/**
 * Daftar printer lokal/jaringan yang terinstal di Windows.
 * Mengembalikan [] jika tidak sedang berjalan di aplikasi desktop (.exe).
 */
export async function listWindowsPrinters() {
  if (!isDesktopApp()) return [];
  const result = await invokeTauri('list_printers');
  return Array.isArray(result) ? result.map(String).filter(Boolean) : [];
}

/**
 * Kirim byte mentah ESC/POS ke spooler printer Windows secara silent (tanpa dialog print).
 */
export async function printRawEscpos(printerName, bytes) {
  const name = String(printerName || '').trim();
  if (!name) {
    throw new Error('Nama printer Windows belum diisi atau dipilih.');
  }
  const payload = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  if (payload.length === 0) {
    throw new Error('Data ESC/POS yang akan dicetak kosong.');
  }
  return invokeTauri('print_raw_escpos', {
    printerName: name,
    bytes: Array.from(payload),
  });
}

/**
 * Tulis file JSON backup ke folder lokal PC secara atomic, menyimpan rolling `keepLatest` terbaru.
 */
export async function writeDesktopBackup(folderPath, filename, jsonContent, keepLatest = 7) {
  const dir = String(folderPath || '').trim();
  if (!dir) {
    throw new Error('Folder backup lokal belum dipilih.');
  }
  return invokeTauri('write_backup_file', {
    folderPath: dir,
    filename: String(filename || ''),
    content: String(jsonContent ?? ''),
    keepLatest: keepLatest ?? null,
  });
}

/**
 * Ambil lokasi default folder auto-backup (<Documents>/POS-Retail-Backup).
 */
export async function getDefaultDesktopBackupDir() {
  if (!isDesktopApp()) return '';
  const result = await invokeTauri('get_default_backup_dir');
  return typeof result === 'string' ? result : '';
}

/**
 * Buka dialog pemilihan folder native Windows melalui Tauri plugin dialog.
 * Mengembalikan null jika dibatalkan atau bukan desktop app.
 */
export async function pickDesktopBackupFolder() {
  if (!isDesktopApp()) return null;
  const openFn = typeof window !== 'undefined' ? window.__TAURI__?.dialog?.open : null;
  if (typeof openFn !== 'function') {
    throw new Error('Plugin dialog native Tauri tidak tersedia.');
  }
  const selected = await openFn({
    directory: true,
    multiple: false,
    title: 'Pilih Folder Backup POS',
  });
  if (typeof selected === 'string' && selected.trim()) {
    return selected.trim();
  }
  return null;
}

/**
 * Ambil versi aplikasi desktop (.exe). Mengembalikan '' jika di browser/PWA.
 */
export async function getDesktopAppVersion() {
  if (!isDesktopApp()) return '';
  const result = await invokeTauri('get_app_version');
  return typeof result === 'string' ? result : '';
}

/**
 * Cek update terbaru dari GitHub Releases (Tauri v2 updater).
 * Mengembalikan object UpdateInfo jika ada update, atau null jika sudah terbaru / bukan desktop app.
 */
export async function checkDesktopUpdate() {
  if (!isDesktopApp()) return null;
  const result = await invokeTauri('check_for_update');
  return result && typeof result === 'object' ? result : null;
}

/**
 * Unduh, verifikasi tanda tangan, pasang update, lalu restart otomatis aplikasi desktop.
 */
export async function installDesktopUpdate() {
  return invokeTauri('install_update');
}

/**
 * Buka tautan WhatsApp eksternal (strict allowlist `https://wa.me/`) secara aman.
 * Di aplikasi desktop (.exe) memakai native ShellExecuteW tanpa cmd.exe; fallback ke window.open.
 */
export async function openExternalUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('https://wa.me/')) {
    throw new Error('Hanya tautan WhatsApp (https://wa.me/) yang diizinkan.');
  }
  if (isDesktopApp()) {
    try {
      await invokeTauri('open_external_url', { url });
      return;
    } catch (err) {
      console.warn('Gagal membuka URL via Tauri, fallback ke window.open:', err);
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
