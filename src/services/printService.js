// printService — orkestrasi cetak struk
import { getByKey } from '../data/db.js';
import { buildReceipt } from '../core/receipt.js';
import { buildShippingLabel } from '../core/shippingLabel.js';
import { renderHTML } from '../print/renderHTML.js';
import { renderESCPOS } from '../print/renderESCPOS.js';
import { openDrawer } from '../print/drawer.js';
import { printBytes, isBluetoothSupported } from '../print/bluetooth.js';
import { isDesktopApp, printRawEscpos, concatEscposBytes } from './desktopBridge.js';

export async function cetakStruk(sale) {
  const toko = (await getByKey('meta', 'toko'))?.value || { nama: 'Toko Saya', alamat: '', telp: '' };
  const printerEnabled = (await getByKey('meta', 'printerEnabled'))?.value ?? false;
  const printerWidth = (await getByKey('meta', 'printerWidth'))?.value || '58';
  const printMethod = (await getByKey('meta', 'printMethod'))?.value || 'browser';
  const printerName = (await getByKey('meta', 'printerName'))?.value || '';
  const drawerEnabled = (await getByKey('meta', 'drawerEnabled'))?.value ?? false;

  // Build dokumen netral
  const doc = buildReceipt(sale, toko);

  if (!printerEnabled) {
    // Printer mati — tampilkan/download HTML
    previewStruk(doc, printerWidth);
    return;
  }

  if (printMethod === 'browser') {
    // Mode browser: window.print()
    cetakViaBrowser(doc, printerWidth);
  } else if (printMethod === 'escpos') {
    // Mode ESC/POS: Bluetooth
    await cetakViaESCPOS(doc, printerWidth, drawerEnabled);
  } else if (printMethod === 'tauri-escpos') {
    // Mode Desktop .exe: silent Win32 ESC/POS (fallback ke browser jika dibuka di web/PWA)
    if (isDesktopApp()) {
      await cetakViaTauriESCPOS(doc, printerWidth, printerName, drawerEnabled);
    } else {
      cetakViaBrowser(doc, printerWidth);
    }
  } else {
    throw new Error('printMethod tidak valid');
  }
}

/**
 * Cetak label pengiriman thermal (tidak pernah membuka laci kas).
 */
export async function cetakLabelPengiriman(record) {
  const toko = (await getByKey('meta', 'toko'))?.value || { nama: 'Toko Saya', alamat: '', telp: '' };
  const printerEnabled = (await getByKey('meta', 'printerEnabled'))?.value ?? false;
  const printerWidth = (await getByKey('meta', 'printerWidth'))?.value || '58';
  const printMethod = (await getByKey('meta', 'printMethod'))?.value || 'browser';
  const printerName = (await getByKey('meta', 'printerName'))?.value || '';

  const doc = buildShippingLabel(record, toko);

  if (!printerEnabled) {
    previewStruk(doc, printerWidth);
    return;
  }

  if (printMethod === 'browser') {
    cetakViaBrowser(doc, printerWidth);
  } else if (printMethod === 'escpos') {
    await cetakViaESCPOS(doc, printerWidth, false);
  } else if (printMethod === 'tauri-escpos') {
    if (isDesktopApp()) {
      await cetakViaTauriESCPOS(doc, printerWidth, printerName, false);
    } else {
      cetakViaBrowser(doc, printerWidth);
    }
  } else {
    throw new Error('printMethod tidak valid');
  }
}

async function cetakViaTauriESCPOS(doc, width, printerName, drawerEnabled) {
  const receiptBytes = renderESCPOS(doc, width);
  const payload = drawerEnabled
    ? concatEscposBytes(receiptBytes, openDrawer())
    : receiptBytes;
  await printRawEscpos(printerName, payload);
}

/**
 * Tes cetak struk uji ke printer thermal Windows dari layar Pengaturan (.exe).
 */
export async function testPrintDesktop(printerName, width = '58') {
  if (!isDesktopApp()) {
    throw new Error('Test Print Win32 hanya tersedia di aplikasi desktop (.exe).');
  }
  const toko = (await getByKey('meta', 'toko'))?.value || { nama: 'POS Retail UMKM' };
  const doc = [
    { type: 'text', align: 'center', bold: true, size: 'large', content: toko.nama || 'POS Retail UMKM' },
    { type: 'text', align: 'center', content: 'TES PRINTER THERMAL WIN32' },
    { type: 'separator' },
    { type: 'row', left: 'Mode', right: 'ESC/POS Silent' },
    { type: 'row', left: 'Lebar', right: `${width}mm` },
    { type: 'row', left: 'Waktu', right: new Date().toLocaleString('id-ID') },
    { type: 'separator' },
    { type: 'text', align: 'center', content: 'Printer siap digunakan.' },
  ];
  const bytes = renderESCPOS(doc, width);
  await printRawEscpos(printerName, bytes);
}

/**
 * Tes kirim sinyal buka laci kas (ESC p 0 25 250) ke printer Windows dari Pengaturan (.exe).
 */
export async function testOpenDrawerDesktop(printerName) {
  if (!isDesktopApp()) {
    throw new Error('Test Buka Laci Win32 hanya tersedia di aplikasi desktop (.exe).');
  }
  await printRawEscpos(printerName, openDrawer());
}

function cetakViaBrowser(doc, width) {
  const html = renderHTML(doc, width);

  // Buka popup window (bukan new tab)
  const win = window.open('', 'PrintWindow', 'width=800,height=600,scrollbars=yes');
  if (!win) {
    throw new Error('Popup diblokir browser. Izinkan popup untuk cetak struk.');
  }

  win.document.write(html);
  win.document.close();

  let closed = false;
  let fallbackTimer = null;
  const safeClose = () => {
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (closed || win.closed) return;
    closed = true;
    try { win.close(); } catch (_) {}
  };

  const triggerPrintAndWatch = () => {
    // Jangan double-trigger (terpanggil dua kali via onload + fallback timeout)
    if (triggerPrintAndWatch._done) return;
    triggerPrintAndWatch._done = true;

    try { win.focus(); win.print(); } catch (_) {}

    // Strategy 1: onafterprint (Chrome/Edge/Firefox modern)
    win.onafterprint = () => setTimeout(safeClose, 150);

    // Strategy 2: matchMedia listener (fallback ketika onafterprint tidak ada/tidak fire)
    if (win.matchMedia) {
      const mediaQueryList = win.matchMedia('print');
      const handler = (mql) => {
        if (!mql.matches) setTimeout(safeClose, 150);
      };
      if (mediaQueryList.addEventListener) {
        mediaQueryList.addEventListener('change', handler);
      } else if (mediaQueryList.addListener) {
        mediaQueryList.addListener(handler);
      }
    }

    // Strategy 3: hard fallback longgar (60 detik) agar dialog print Windows tidak tertutup paksa saat memilih printer.
    fallbackTimer = setTimeout(safeClose, 60000);
  };

  // Kalau dokumen sudah complete (load cepat), langsung trigger; kalau belum, tunggu onload
  if (win.document.readyState === 'complete') {
    triggerPrintAndWatch();
  } else {
    win.onload = triggerPrintAndWatch;
    // Fallback kalau onload tak pernah fire
    setTimeout(triggerPrintAndWatch, 800);
  }
}

async function cetakViaESCPOS(doc, width, drawerEnabled) {
  if (!isBluetoothSupported()) {
    throw new Error('Browser tidak support Web Bluetooth. Gunakan Chrome/Edge Android.');
  }

  try {
    // Render ESC/POS
    const bytes = renderESCPOS(doc, width);

    // Kirim ke printer
    await printBytes(bytes);

    // Buka laci (opsional)
    if (drawerEnabled) {
      const drawerCmd = openDrawer();
      await printBytes(drawerCmd);
    }
  } catch (err) {
    throw new Error(`Gagal cetak ESC/POS: ${err.message}`);
  }
}

function previewStruk(doc, width) {
  const html = renderHTML(doc, width);
  const win = window.open('', '_blank');
  if (!win) {
    throw new Error('Popup diblokir browser. Izinkan popup untuk preview struk.');
  }
  win.document.write(html);
  win.document.close();
  
  // Tampilkan pesan bahwa ini preview (printer mati)
  win.onload = () => {
    const body = win.document.body;
    const notice = win.document.createElement('div');
    notice.style.cssText = 'position:fixed; top:10px; left:50%; transform:translateX(-50%); background:#fef2f2; border:1px solid #fca5a5; padding:8px 16px; border-radius:4px; font-family:sans-serif; font-size:14px;';
    notice.textContent = 'Preview (printer tidak aktif)';
    body.insertBefore(notice, body.firstChild);
  };
}

// Helper: pair printer (dipanggil dari UI Pengaturan)
export async function pairBluetoothPrinter() {
  const { pairPrinter } = await import('../print/bluetooth.js');
  return pairPrinter();
}
