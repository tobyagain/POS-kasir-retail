// UI Pengaturan — Identitas toko (+ logo), tema, printer, laci, metode bayar, backup, arsip
import { getByKey, put } from '../data/db.js';
import {
  pairBluetoothPrinter,
  testPrintDesktop,
  testOpenDrawerDesktop,
} from '../services/printService.js';
import {
  isDesktopApp,
  listWindowsPrinters,
  writeDesktopBackup,
  getDefaultDesktopBackupDir,
  pickDesktopBackupFolder,
  getDesktopAppVersion,
  checkDesktopUpdate,
  installDesktopUpdate,
} from '../services/desktopBridge.js';
import { exportDatabase, importDatabase } from '../services/reportService.js';
import { autoArchiveOldData, restoreArchive } from '../services/archiveService.js';
import { parseImportPelanggan } from '../core/importPelanggan.js';
import { importPelangganBulk } from '../services/customerService.js';
import {
  getBackupStatus,
  setAutoBackupOnShiftClose,
  pickBackupFolder,
  clearBackupFolder,
  performBackup,
} from '../services/backupService.js';
import { THEMES, getThemeMeta, saveTheme, getStoreInitials } from './theme.js';
import { escapeHtml, formatWaktu, showToast } from './utils.js';

function resizeImageToDataUrl(file, maxSize = 256) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak valid'));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round((img.width || maxSize) * scale));
        const h = Math.max(1, Math.round((img.height || maxSize) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/png'));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function syncThemeCardsUI(themeId) {
  const meta = getThemeMeta(themeId);
  document.querySelectorAll('.theme-card').forEach((card) => {
    card.classList.toggle('active', card.dataset.value === meta.id);
  });
  const sum = document.getElementById('meta-summary-tema');
  if (sum) sum.textContent = `${meta.name} (${meta.mode})`;
}
window.syncThemeCardsUI = syncThemeCardsUI;

function bindPengaturanDelegation() {
  const panel = document.querySelector('[data-panel="pengaturan"]');
  if (!panel || panel.dataset.pengaturanBound === '1') return;
  panel.dataset.pengaturanBound = '1';

  panel.addEventListener('click', async (e) => {
    const target = e.target.closest('[data-action-pengaturan]');
    if (!target) return;
    const action = target.dataset.actionPengaturan;
    const value = target.dataset.value;

    if (action === 'toggle-accordion') window.toggleAccordion(value);
    if (action === 'select-theme') {
      const meta = await saveTheme(value);
      syncThemeCardsUI(meta.id);
      showToast(`Tema "${meta.name}" diterapkan`, 'success');
    }
    if (action === 'select-cart-side') {
      const side = value === 'right' ? 'right' : 'left';
      try {
        localStorage.setItem('pos_kasir_cart_side', side);
      } catch {}
      document.querySelectorAll('[data-action-pengaturan="select-cart-side"]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.value === side);
      });
      const kasirRoot = document.getElementById('kasir-root');
      if (kasirRoot) {
        kasirRoot.classList.toggle('kasir-layout--cart-right', side === 'right');
      }
      showToast(
        side === 'left'
          ? 'Posisi keranjang kasir: Kiri (ala OlseraPOS)'
          : 'Posisi keranjang kasir: Kanan',
        'success'
      );
    }
    if (action === 'upload-logo') {
      document.getElementById('input-logo-toko')?.click();
    }
    if (action === 'remove-logo') {
      await put('meta', { key: 'tokoLogo', value: '' });
      const toko = (await getByKey('meta', 'toko'))?.value || { nama: 'POS Retail' };
      const box = document.getElementById('pengaturan-logo-preview');
      if (box) box.textContent = getStoreInitials(toko.nama);
      target.disabled = true;
      await window.refreshTopbar?.();
      showToast('Logo dihapus — kembali ke monogram toko', 'info');
    }
    if (action === 'pair-bluetooth') window.pairPrinterBluetooth();
    if (action === 'refresh-windows-printers') {
      target.disabled = true;
      try {
        await refreshWindowsPrinterDropdown();
        showToast('Daftar printer Windows diperbarui', 'success');
      } catch (err) {
        showToast('Gagal memuat printer Windows: ' + err.message, 'error');
      } finally {
        target.disabled = false;
      }
    }
    if (action === 'test-print-desktop') {
      const printerName = document.getElementById('input-windows-printer-name')?.value?.trim() || '';
      const width = document.querySelector('#form-printer select[name="printerWidth"]')?.value || '58';
      target.disabled = true;
      try {
        await testPrintDesktop(printerName, width);
        showToast(`Test print terkirim ke "${printerName}"`, 'success');
      } catch (err) {
        showToast('Gagal test print: ' + err.message, 'error');
      } finally {
        target.disabled = false;
      }
    }
    if (action === 'test-drawer-desktop') {
      const printerName = document.getElementById('input-windows-printer-name')?.value?.trim() || '';
      target.disabled = true;
      try {
        await testOpenDrawerDesktop(printerName);
        showToast(`Sinyal buka laci terkirim ke "${printerName}"`, 'success');
      } catch (err) {
        showToast('Gagal buka laci: ' + err.message, 'error');
      } finally {
        target.disabled = false;
      }
    }
    if (action === 'pick-desktop-backup-dir') {
      try {
        const picked = await pickDesktopBackupFolder();
        if (!picked) return;
        await put('meta', { key: 'desktopBackupDir', value: picked });
        const label = document.getElementById('desktop-backup-dir-label');
        if (label) label.textContent = picked;
        showToast('Folder auto-backup desktop disimpan', 'success');
      } catch (err) {
        showToast('Gagal pilih folder lokal: ' + err.message, 'error');
      }
    }
    if (action === 'backup-desktop-now') {
      target.disabled = true;
      try {
        let dir = (await getByKey('meta', 'desktopBackupDir'))?.value || '';
        if (!dir) dir = await getDefaultDesktopBackupDir();
        if (!dir) throw new Error('Folder backup lokal belum dipilih.');
        await put('meta', { key: 'desktopBackupDir', value: dir });
        const backup = await exportDatabase();
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const filename = `pos-autobackup-${yyyy}-${mm}-${dd}.json`;
        const savedPath = await writeDesktopBackup(dir, filename, JSON.stringify(backup, null, 2), 7);
        await put('meta', { key: 'backupTerakhir', value: Date.now() });
        const label = document.getElementById('desktop-backup-dir-label');
        if (label) label.textContent = dir;
        await window.refreshTopbar?.();
        await updateBackupSummaryMeta();
        showToast(`Auto-backup tersimpan: ${savedPath}`, 'success');
      } catch (err) {
        showToast('Gagal auto-backup desktop: ' + err.message, 'error');
      } finally {
        target.disabled = false;
      }
    }
    if (action === 'export-backup') window.exportBackup();
    if (action === 'import-backup') window.importBackup();
    if (action === 'pick-backup-folder') {
      try {
        const res = await pickBackupFolder();
        const label = document.getElementById('backup-folder-label');
        if (label) label.textContent = `Folder aktif: ${res.folderName}`;
        const clearBtn = document.getElementById('btn-clear-backup-folder');
        if (clearBtn) clearBtn.disabled = false;
        showToast(`Folder backup aktif: ${res.folderName}`, 'success');
      } catch (err) {
        if (err?.name === 'AbortError') return;
        showToast('Gagal pilih folder: ' + err.message, 'error');
      }
    }
    if (action === 'clear-backup-folder') {
      await clearBackupFolder();
      const label = document.getElementById('backup-folder-label');
      if (label) label.textContent = 'Belum dipilih (otomatis unduh ke folder Downloads)';
      target.disabled = true;
      showToast('Folder backup dilepas', 'info');
    }
    if (action === 'check-desktop-update') {
      const statusEl = document.getElementById('desktop-update-status');
      target.disabled = true;
      if (statusEl) {
        statusEl.style.display = 'block';
        statusEl.className = 'notice-info';
        statusEl.textContent = 'Mengecek pembaruan di GitHub Releases…';
      }
      try {
        const info = await checkDesktopUpdate();
        if (info?.version) {
          window.setDesktopUpdateAvailable?.(info);
          if (statusEl) {
            statusEl.className = 'notice-success';
            statusEl.innerHTML = `Update <strong>v${escapeHtml(info.version)}</strong> tersedia (sekarang v${escapeHtml(info.currentVersion || '-')}). ` +
              `<button type="button" class="primary btn-sm" style="margin-left:8px;" data-action-pengaturan="install-desktop-update-now" data-value="${escapeHtml(info.version)}">Update &amp; Restart</button>`;
          }
          showToast(`Update v${info.version} tersedia`, 'info');
        } else {
          if (statusEl) {
            statusEl.className = 'notice-success';
            statusEl.textContent = 'Aplikasi sudah versi terbaru.';
          }
          showToast('Aplikasi sudah versi terbaru', 'success');
        }
      } catch {
        if (statusEl) {
          statusEl.className = 'notice-warn';
          statusEl.textContent = 'Tidak dapat mengecek update — pastikan PC terhubung internet.';
        }
      } finally {
        target.disabled = false;
      }
    }
    if (action === 'install-desktop-update-now') {
      const ver = value || 'terbaru';
      const ok = confirm(
        `Update POS Retail UMKM ke v${ver}?\n\n` +
        'Aplikasi akan mengunduh pembaruan (~2 MB) dan restart otomatis. Data transaksi & pelanggan tetap aman.'
      );
      if (!ok) return;
      target.disabled = true;
      target.textContent = 'Mengunduh…';
      try {
        await installDesktopUpdate();
      } catch (err) {
        target.disabled = false;
        target.textContent = 'Update & Restart';
        showToast('Gagal memasang update: ' + err.message, 'error');
      }
    }
    if (action === 'archive-old') window.archiveOldData();
    if (action === 'restore-archive') window.restoreArchiveFile();
  });
}

export async function initPengaturanUI() {
  bindPengaturanDelegation();
  await renderPengaturan();
}

window.pairPrinterBluetooth = async () => {
  try {
    const result = await pairBluetoothPrinter();
    if (result.success) {
      showToast(`Printer terpair: ${result.name}`, 'success');
    } else {
      showToast(`Gagal pair: ${result.error}`, 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
};

window.toggleAccordion = (id) => {
  const content = document.getElementById(`content-${id}`);
  const arrow = document.getElementById(`arrow-${id}`);
  if (!content || !arrow) return;
  content.classList.toggle('open');
  arrow.classList.toggle('open');
};

window.exportBackup = async () => {
  try {
    const res = await performBackup({ label: 'manual' });
    const msg = res.method === 'folder'
      ? `Backup tersimpan ke folder "${res.folderName}" (${res.filename})`
      : `Backup berhasil diunduh (${res.filename})`;
    showToast(msg, 'success');
    await window.refreshTopbar?.();
    await updateBackupSummaryMeta();
  } catch (err) {
    showToast('Gagal backup: ' + err.message, 'error');
  }
};

async function updateBackupSummaryMeta() {
  const status = await getBackupStatus();
  const sum = document.getElementById('meta-summary-backup');
  if (sum) {
    sum.textContent = `${status.autoBackupOnShiftClose ? 'Auto-Shift ON' : 'Manual'} · ${status.backupTerakhir ? `Terakhir: ${formatWaktu(status.backupTerakhir)}` : 'Belum pernah backup'}`;
  }
}

window.importBackup = () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const konfirm = confirm('Import backup akan MENIMPA semua data saat ini.\n\nData lama akan hilang permanen. Yakin?');
    if (!konfirm) return;

    try {
      const text = await file.text();
      const backup = JSON.parse(text);
      await importDatabase(backup);
      alert('Backup berhasil diimport.\n\nHalaman akan refresh.');
      setTimeout(() => location.reload(), 400);
    } catch (err) {
      showToast('Gagal import: ' + err.message, 'error');
    }
  };
  input.click();
};

window.archiveOldData = async () => {
  const konfirm = confirm(
    'Arsipkan data transaksi >1 tahun?\n\n' +
    '- Database aktif jadi lebih cepat\n' +
    '- File arsip ter-download (simpan aman)\n' +
    '- Data lama terhapus dari database aktif (bisa restore kapan saja)\n\n' +
    'Lanjut?'
  );
  if (!konfirm) return;

  try {
    const counts = await autoArchiveOldData(12);
    alert(
      `Arsip berhasil!\n\n` +
      `Dihapus dari database:\n` +
      `- ${counts.sales} penjualan\n` +
      `- ${counts.purchases} barang masuk\n` +
      `- ${counts.shifts} shift\n` +
      `- ${counts.cashflow} kas masuk/keluar\n` +
      `- ${counts.stockMoves} mutasi stok\n\n` +
      `File arsip sudah didownload. Simpan aman untuk audit nanti.`
    );
    setTimeout(() => location.reload(), 400);
  } catch (err) {
    showToast('Gagal arsip: ' + err.message, 'error');
  }
};

window.restoreArchiveFile = () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const konfirm = confirm(
      'Restore arsip ini?\n\n' +
      '- Data dari arsip akan masuk kembali ke database\n' +
      '- Data existing tidak tertimpa (merge safe)\n\n' +
      'Lanjut?'
    );
    if (!konfirm) return;

    try {
      const text = await file.text();
      const archive = JSON.parse(text);
      const result = await restoreArchive(archive);
      alert(
        `Restore berhasil!\n\n` +
        `Dikembalikan:\n` +
        `- ${result.restored.sales} penjualan\n` +
        `- ${result.restored.purchases} barang masuk\n` +
        `- ${result.restored.shifts} shift\n` +
        `- ${result.restored.cashflow} kas masuk/keluar\n` +
        `- ${result.restored.stockMoves} mutasi stok\n\n` +
        `Halaman akan refresh.`
      );
      setTimeout(() => location.reload(), 400);
    } catch (err) {
      showToast('Gagal restore arsip: ' + err.message, 'error');
    }
  };
  input.click();
};

function renderSwitchRow({ name, title, desc, checked, disabled = false }) {
  return `
    <label class="switch-row">
      <span class="switch-info">
        <div class="switch-title">${escapeHtml(title)}</div>
        ${desc ? `<div class="switch-desc">${escapeHtml(desc)}</div>` : ''}
      </span>
      <span class="switch">
        <input type="checkbox" name="${escapeHtml(name)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
        <span class="switch-track"></span>
      </span>
    </label>
  `;
}

function buildAutobackupLabel(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `pos-autobackup-${yyyy}-${mm}-${dd}.json`;
}

async function refreshWindowsPrinterDropdown() {
  const select = document.getElementById('select-windows-printer');
  const input = document.getElementById('input-windows-printer-name');
  if (!select) return;
  const printers = await listWindowsPrinters();
  const current = input?.value?.trim() || '';
  const options = ['<option value="">— Pilih Printer Windows —</option>'];
  for (const name of printers) {
    const selected = name === current ? 'selected' : '';
    options.push(`<option value="${escapeHtml(name)}" ${selected}>${escapeHtml(name)}</option>`);
  }
  if (current && !printers.includes(current)) {
    options.push(`<option value="${escapeHtml(current)}" selected>${escapeHtml(current)} (tersimpan)</option>`);
  }
  select.innerHTML = options.join('');
}

async function renderPengaturan() {
  const desktopMode = isDesktopApp();
  const toko = (await getByKey('meta', 'toko'))?.value || { nama: 'Toko Saya', alamat: '', telp: '' };
  const logoRaw = (await getByKey('meta', 'tokoLogo'))?.value || '';
  const tokoLogo = typeof logoRaw === 'string' && /^data:image\/(png|jpe?g|webp);base64,/i.test(logoRaw) ? logoRaw : '';
  const activeThemeId = (await getByKey('meta', 'uiTheme'))?.value || document.documentElement.dataset.theme || 'slate-teal';
  const activeTheme = getThemeMeta(activeThemeId);
  const printerEnabled = (await getByKey('meta', 'printerEnabled'))?.value ?? false;
  const printerWidth = (await getByKey('meta', 'printerWidth'))?.value || '58';
  const drawerEnabled = (await getByKey('meta', 'drawerEnabled'))?.value ?? false;
  const printMethod = (await getByKey('meta', 'printMethod'))?.value || 'browser';
  const printerName = (await getByKey('meta', 'printerName'))?.value || '';
  const resetStrukBulanan = (await getByKey('meta', 'resetStrukBulanan'))?.value ?? true;
  const metodeBayarAktif = (await getByKey('meta', 'metodeBayarAktif'))?.value || ['tunai', 'qris'];
  const cartSide = (() => {
    try {
      return localStorage.getItem('pos_kasir_cart_side') === 'right' ? 'right' : 'left';
    } catch {
      return 'left';
    }
  })();
  const backupStatus = await getBackupStatus();
  let desktopBackupDir = '';
  let desktopAppVersion = '';
  if (desktopMode) {
    desktopBackupDir = (await getByKey('meta', 'desktopBackupDir'))?.value || '';
    if (!desktopBackupDir) {
      try {
        desktopBackupDir = await getDefaultDesktopBackupDir();
      } catch (_) {}
    }
    try {
      desktopAppVersion = await getDesktopAppVersion();
    } catch (_) {}
  }

  const container = document.querySelector('[data-panel="pengaturan"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div>
          <h2 class="page-title">Pengaturan</h2>
          <div class="page-subtitle">Konfigurasi identitas &amp; logo toko, tema warna, printer struk, metode bayar, dan backup lokal</div>
        </div>
      </div>

      <div class="page-scroll">
        <div style="max-width:780px;">
          <div class="accordion-section">
            <div class="accordion-header" data-action-pengaturan="toggle-accordion" data-value="toko">
              <h2>Identitas &amp; Logo Toko</h2>
              <span class="accordion-meta" id="meta-summary-toko">${escapeHtml(toko.nama || 'Belum diisi')}${tokoLogo ? ' · Logo kustom' : ''}</span>
              <span class="accordion-arrow" id="arrow-toko">▼</span>
            </div>
            <div class="accordion-content" id="content-toko">
              <div class="accordion-body">
                <div class="logo-upload-row">
                  <div class="logo-preview-box" id="pengaturan-logo-preview">${tokoLogo ? '' : escapeHtml(getStoreInitials(toko.nama))}</div>
                  <div style="flex:1; min-width:180px;">
                    <div style="font-size:13.5px; font-weight:700; color:var(--text);">Logo Toko (Offline)</div>
                    <div style="font-size:12px; color:var(--text-mute); margin-top:2px;">
                      Tampil di sidebar pojok kiri atas. Otomatis dikompres <=256px dan disimpan lokal di perangkat.
                    </div>
                  </div>
                  <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <input type="file" id="input-logo-toko" accept="image/*" style="display:none;">
                    <button type="button" class="secondary btn-sm" data-action-pengaturan="upload-logo">Upload Logo</button>
                    <button type="button" id="btn-remove-logo" class="secondary btn-sm btn-danger" data-action-pengaturan="remove-logo" ${tokoLogo ? '' : 'disabled'}>Hapus</button>
                  </div>
                </div>

                <form id="form-toko">
                  <div class="mb-1">
                    <label>Nama Toko <span class="text-red">*</span></label>
                    <input type="text" name="nama" value="${escapeHtml(toko.nama || '')}" required style="width:100%;">
                  </div>
                  <div class="mb-1">
                    <label>Alamat</label>
                    <textarea name="alamat" rows="2" style="width:100%;">${escapeHtml(toko.alamat || '')}</textarea>
                  </div>
                  <div class="mb-1">
                    <label>Telp / WhatsApp</label>
                    <input type="text" name="telp" value="${escapeHtml(toko.telp || '')}" style="width:100%;">
                  </div>
                  <div class="mb-2">
                    <label>Info Rekening Transfer (untuk Invoice Delivery)</label>
                    <textarea name="rekening" rows="2" placeholder="Contoh: BCA 1234567890 a.n. Toko Saya" style="width:100%;">${escapeHtml(toko.rekening || '')}</textarea>
                  </div>
                  <button type="submit" class="primary" style="width:100%;">Simpan Identitas Toko</button>
                </form>
              </div>
            </div>
          </div>
          <div class="accordion-section">
            <div class="accordion-header" data-action-pengaturan="toggle-accordion" data-value="tema">
              <h2>Tampilan &amp; Tema Warna</h2>
              <span class="accordion-meta" id="meta-summary-tema">${escapeHtml(activeTheme.name)} (${escapeHtml(activeTheme.mode)})</span>
              <span class="accordion-arrow" id="arrow-tema">▼</span>
            </div>
            <div class="accordion-content" id="content-tema">
              <div class="accordion-body">
                <p style="font-size:12.5px; color:var(--text-soft); margin-bottom:10px;">
                  Pilih tema favorit untuk kenyamanan mata siang/malam. Anda juga bisa ganti cepat lewat tombol <strong>Tema</strong> di pojok kiri bawah.
                </p>
                <div class="theme-grid">
                  ${THEMES.map((t) => `
                    <button type="button" class="theme-card ${t.id === activeTheme.id ? 'active' : ''}" data-action-pengaturan="select-theme" data-value="${escapeHtml(t.id)}">
                      <div class="theme-card-top">
                        <span class="swatch-group">
                          ${t.swatches.map((hex) => `<span class="swatch-dot" style="background:${escapeHtml(hex)};"></span>`).join('')}
                        </span>
                        <span class="badge badge-neutral" style="font-size:10.5px;">${escapeHtml(t.mode)}</span>
                      </div>
                      <div class="theme-card-name">${escapeHtml(t.name)}</div>
                      <div class="theme-card-tag">${escapeHtml(t.tag)}</div>
                    </button>
                  `).join('')}
                </div>

                <div class="pref-row">
                  <div>
                    <div class="switch-title">Posisi Keranjang Kasir</div>
                    <div class="switch-desc">Default kiri ala OlseraPOS Windows, atau pindahkan ke kanan sesuai kebiasaan kasir.</div>
                  </div>
                  <div class="pref-segmented" role="group" aria-label="Posisi Keranjang Kasir">
                    <button type="button" class="pref-seg-btn ${cartSide === 'left' ? 'active' : ''}" data-action-pengaturan="select-cart-side" data-value="left">Kiri (ala OlseraPOS)</button>
                    <button type="button" class="pref-seg-btn ${cartSide === 'right' ? 'active' : ''}" data-action-pengaturan="select-cart-side" data-value="right">Kanan</button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="accordion-section">
            <div class="accordion-header" data-action-pengaturan="toggle-accordion" data-value="printer">
              <h2>Printer &amp; Laci Kas</h2>
              <span class="accordion-meta" id="meta-summary-printer">${printerEnabled ? 'Aktif' : 'Preview'} · ${escapeHtml(printerWidth)}mm · ${escapeHtml(printMethod)}</span>
              <span class="accordion-arrow" id="arrow-printer">▼</span>
            </div>
            <div class="accordion-content" id="content-printer">
              <div class="accordion-body">
                <form id="form-printer">
                  ${renderSwitchRow({
                    name: 'printerEnabled',
                    title: 'Aktifkan Printer',
                    desc: 'Jika mati, struk ditampilkan sebagai preview HTML saat transaksi selesai',
                    checked: printerEnabled
                  })}
                  ${renderSwitchRow({
                    name: 'drawerEnabled',
                    title: 'Buka Laci Kas Otomatis',
                    desc: 'Berlaku langsung pada metode ESC/POS; mode browser diatur via driver printer',
                    checked: drawerEnabled
                  })}

                  <div style="display:grid; grid-template-columns:1fr 1fr; gap:1rem; margin-top:0.85rem;">
                    <div>
                      <label>Lebar Kertas</label>
                      <select name="printerWidth" style="width:100%;">
                        <option value="58" ${printerWidth === '58' ? 'selected' : ''}>58mm (32 kolom)</option>
                        <option value="80" ${printerWidth === '80' ? 'selected' : ''}>80mm (48 kolom)</option>
                      </select>
                    </div>
                    <div>
                      <label>Metode Cetak</label>
                      <select name="printMethod" id="select-print-method" style="width:100%;">
                        <option value="browser" ${printMethod === 'browser' ? 'selected' : ''}>Browser (Windows)</option>
                        <option value="tauri-escpos" ${printMethod === 'tauri-escpos' ? 'selected' : ''}>Desktop .exe Silent Print (ESC/POS Win32)</option>
                        <option value="escpos" ${printMethod === 'escpos' ? 'selected' : ''}>ESC/POS (Android Bluetooth)</option>
                      </select>
                    </div>
                  </div>

                  <div id="desktop-printer-settings" style="display:${(desktopMode || printMethod === 'tauri-escpos') ? 'block' : 'none'}; margin-top:0.85rem; padding:0.75rem; border:1px solid var(--border); border-radius:8px; background:var(--surface-2, var(--bg-soft, transparent));">
                    <div style="font-size:13px; font-weight:700; color:var(--text); margin-bottom:2px;">
                      Printer Thermal Windows (Khusus Aplikasi .exe)
                    </div>
                    <div style="font-size:11.5px; color:var(--text-mute); margin-bottom:0.6rem;">
                      ${desktopMode
                        ? 'Cetak struk silent &amp; buka laci otomatis langsung lewat spooler Win32 tanpa dialog browser.'
                        : 'Pengaturan ini aktif saat dibuka di aplikasi desktop (.exe). Di browser biasa akan otomatis fallback ke mode cetak browser.'}
                    </div>
                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.65rem;">
                      <div>
                        <label style="font-size:12px;">Daftar Printer Terinstal</label>
                        <select id="select-windows-printer" style="width:100%;" ${desktopMode ? '' : 'disabled'}>
                          <option value="">${desktopMode ? '— Pilih Printer Windows —' : 'Hanya di aplikasi .exe'}</option>
                          ${printerName ? `<option value="${escapeHtml(printerName)}" selected>${escapeHtml(printerName)}</option>` : ''}
                        </select>
                      </div>
                      <div>
                        <label style="font-size:12px;">Nama Printer Thermal</label>
                        <input type="text" name="printerName" id="input-windows-printer-name" value="${escapeHtml(printerName)}" placeholder="Contoh: EPSON TM-T82 Receipt" style="width:100%;">
                      </div>
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:0.65rem;">
                      <button type="button" class="secondary btn-sm" data-action-pengaturan="refresh-windows-printers" ${desktopMode ? '' : 'disabled'}>Refresh Printer</button>
                      <button type="button" class="secondary btn-sm" data-action-pengaturan="test-print-desktop" ${desktopMode ? '' : 'disabled'}>Test Print</button>
                      <button type="button" class="secondary btn-sm" data-action-pengaturan="test-drawer-desktop" ${desktopMode ? '' : 'disabled'}>Test Buka Laci</button>
                    </div>
                  </div>

                  <div style="display:flex; gap:8px; margin-top:1rem;">
                    <button type="submit" class="primary" style="flex:1;">Simpan Pengaturan Printer</button>
                    <button type="button" class="secondary" data-action-pengaturan="pair-bluetooth">Pair Bluetooth</button>
                  </div>
                </form>
              </div>
            </div>
          </div>

          <div class="accordion-section">
            <div class="accordion-header" data-action-pengaturan="toggle-accordion" data-value="umum">
              <h2>Pengaturan Umum &amp; Metode Bayar</h2>
              <span class="accordion-meta" id="meta-summary-umum">${escapeHtml(metodeBayarAktif.join(', ').toUpperCase())} · Reset: ${resetStrukBulanan ? 'Bulanan' : 'Terus'}</span>
              <span class="accordion-arrow" id="arrow-umum">▼</span>
            </div>
            <div class="accordion-content" id="content-umum">
              <div class="accordion-body">
                <form id="form-umum">
                  ${renderSwitchRow({
                    name: 'resetStrukBulanan',
                    title: 'Reset nomor struk tiap bulan',
                    desc: 'Format TRX-YYMM-NNNN kembali ke 0001 setiap ganti bulan',
                    checked: resetStrukBulanan
                  })}

                  <div style="margin-top:0.85rem; padding-top:0.75rem; border-top:1px solid var(--border);">
                    <div style="font-weight:700; font-size:13px; color:var(--text); margin-bottom:4px;">Metode Bayar Aktif di Kasir</div>
                    ${renderSwitchRow({ name: 'metodeTunaiDisabled', title: 'Tunai', desc: 'Selalu aktif untuk transaksi laci kas', checked: true, disabled: true })}
                    ${renderSwitchRow({ name: 'metodeQris', title: 'QRIS', desc: 'Shortcut cepat Alt+Q di Kasir', checked: metodeBayarAktif.includes('qris') })}
                    ${renderSwitchRow({ name: 'metodeTransfer', title: 'Transfer Bank', desc: 'Tampilkan tombol Transfer di layar Kasir', checked: metodeBayarAktif.includes('transfer') })}
                    ${renderSwitchRow({ name: 'metodeKartu', title: 'Kartu (Debit/Kredit)', desc: 'Tampilkan tombol Kartu di layar Kasir', checked: metodeBayarAktif.includes('kartu') })}
                  </div>

                  <button type="submit" class="primary mt-2" style="width:100%;">Simpan Pengaturan</button>
                </form>

                ${desktopMode ? `
                <div style="margin-top:1rem; padding-top:0.85rem; border-top:1px solid var(--border);">
                  <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                    <div>
                      <div style="font-weight:700; font-size:13px; color:var(--text);">Pembaruan Aplikasi Desktop (.exe)</div>
                      <div style="font-size:12px; color:var(--text-soft); margin-top:2px;">
                        Versi terpasang: <strong class="num">v${escapeHtml(desktopAppVersion || '1.1.1')}</strong>
                      </div>
                    </div>
                    <button type="button" class="secondary btn-sm" data-action-pengaturan="check-desktop-update">Cek Update Sekarang</button>
                  </div>
                  <div id="desktop-update-status" style="display:none; margin-top:8px; padding:8px 10px; border-radius:6px; font-size:12px; font-weight:600;"></div>
                </div>
                ` : ''}
              </div>
            </div>
          </div>

          <div class="accordion-section">
            <div class="accordion-header" data-action-pengaturan="toggle-accordion" data-value="backup">
              <h2>Backup &amp; Restore</h2>
              <span class="accordion-meta" id="meta-summary-backup">${backupStatus.autoBackupOnShiftClose ? 'Auto-Shift ON' : 'Manual'} · ${backupStatus.backupTerakhir ? `Terakhir: ${formatWaktu(backupStatus.backupTerakhir)}` : 'Belum pernah backup'}</span>
              <span class="accordion-arrow" id="arrow-backup">▼</span>
            </div>
            <div class="accordion-content" id="content-backup">
              <div class="accordion-body notice-warn">
                ${renderSwitchRow({
                  name: 'autoBackupOnShiftClose',
                  title: 'Auto-Backup Setiap Tutup Shift',
                  desc: 'Otomatis simpan file JSON backup setiap kali kasir menutup shift',
                  checked: backupStatus.autoBackupOnShiftClose
                })}

                <div class="backup-folder-box">
                  <div style="flex:1; min-width:200px;">
                    <div id="backup-folder-label" style="font-size:13px; font-weight:700; color:var(--text);">
                      ${backupStatus.hasFolder ? `Folder aktif: ${escapeHtml(backupStatus.folderName)}` : 'Belum dipilih (otomatis unduh ke folder Downloads)'}
                    </div>
                    <div style="font-size:11.5px; color:var(--text-mute); margin-top:2px;">
                      Tips: pilih folder Google Drive / OneDrive di PC agar otomatis tersinkron ke cloud.
                    </div>
                  </div>
                  ${backupStatus.fsSupported ? `
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                      <button type="button" class="secondary btn-sm" data-action-pengaturan="pick-backup-folder">Pilih Folder Backup</button>
                      <button type="button" id="btn-clear-backup-folder" class="secondary btn-sm btn-danger" data-action-pengaturan="clear-backup-folder" ${backupStatus.hasFolder ? '' : 'disabled'}>Lepas</button>
                    </div>
                  ` : `
                    <span class="badge badge-neutral">Simpan via Unduhan Browser</span>
                  `}
                </div>

                ${desktopMode ? `
                <div class="backup-folder-box" style="border-style:solid; border-color:var(--accent, var(--border-strong));">
                  <div style="flex:1; min-width:200px;">
                    <div style="font-size:13px; font-weight:700; color:var(--text);">Auto-Backup Folder Lokal Desktop (.exe)</div>
                    <div id="desktop-backup-dir-label" style="font-size:12px; color:var(--text-soft); margin-top:2px; word-break:break-all;">
                      ${escapeHtml(desktopBackupDir || 'Belum dipilih')}
                    </div>
                    <div style="font-size:11.5px; color:var(--text-mute); margin-top:2px;">
                      Menulis <code>${escapeHtml(buildAutobackupLabel())}</code> langsung tanpa izin browser (rolling 7 hari terakhir).
                    </div>
                  </div>
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    <button type="button" class="secondary btn-sm" data-action-pengaturan="pick-desktop-backup-dir">Pilih Folder Lokal</button>
                    <button type="button" class="primary btn-sm" data-action-pengaturan="backup-desktop-now">Backup ke Folder Sekarang</button>
                  </div>
                </div>
                ` : ''}

                <p style="font-size:12.5px; margin-bottom:0.85rem; line-height:1.5;">
                  <strong>Backup:</strong> Simpan seluruh produk, penjualan, shift, kas, stok &amp; logo ke file JSON.<br>
                  <strong>Import:</strong> Pulihkan dari file JSON backup. Data aktif saat ini akan ditimpa.
                </p>
                <div style="display:flex; gap:8px;">
                  <button type="button" data-action-pengaturan="export-backup" class="primary" style="flex:1;">Backup Sekarang</button>
                  <button type="button" data-action-pengaturan="import-backup" class="secondary btn-danger" style="flex:1;">Import Backup</button>
                </div>

                <div style="margin-top:1rem; padding-top:0.85rem; border-top:1px dashed var(--border-strong);">
                  <div style="font-size:12.5px; margin-bottom:0.5rem; line-height:1.5;">
                    <strong>Import Pelanggan (CSV / JSON):</strong> Tambah/perbarui data pelanggan (misal ekspor Olsera) ke IndexedDB lokal tanpa menimpa transaksi.
                  </div>
                  <button type="button" id="btn-import-pelanggan" class="secondary" style="width:100%;">
                    Import Pelanggan (CSV / JSON)
                  </button>
                  <div id="import-pelanggan-status" style="display:none; margin-top:8px; padding:8px 10px; border-radius:6px; font-size:12px; font-weight:600;"></div>
                </div>
              </div>
            </div>
          </div>

          <div class="accordion-section">
            <div class="accordion-header" data-action-pengaturan="toggle-accordion" data-value="arsip">
              <h2>Arsip Data Lama</h2>
              <span class="accordion-meta">Data &gt; 1 tahun</span>
              <span class="accordion-arrow" id="arrow-arsip">▼</span>
            </div>
            <div class="accordion-content" id="content-arsip">
              <div class="accordion-body notice-info">
                <p style="font-size:13px; margin-bottom:1rem; line-height:1.5;">
                  Arsipkan transaksi &gt; 1 tahun ke file JSON terpisah agar database tetap ringan. Shift yang masih terbuka tidak akan tersentuh, dan arsip bisa di-restore kapan saja.
                </p>
                <div style="display:flex; gap:8px;">
                  <button data-action-pengaturan="archive-old" class="primary" style="flex:1;">Arsip Data &gt;1 Tahun</button>
                  <button data-action-pengaturan="restore-archive" class="secondary" style="flex:1;">Restore Arsip</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  if (tokoLogo) {
    const previewBox = document.getElementById('pengaturan-logo-preview');
    if (previewBox) {
      const img = document.createElement('img');
      img.src = tokoLogo;
      img.alt = toko.nama || 'Logo Toko';
      previewBox.appendChild(img);
    }
  }

  document.getElementById('input-logo-toko').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await resizeImageToDataUrl(file, 256);
      await put('meta', { key: 'tokoLogo', value: dataUrl });
      const previewBox = document.getElementById('pengaturan-logo-preview');
      if (previewBox) {
        previewBox.innerHTML = '';
        const img = document.createElement('img');
        img.src = dataUrl;
        img.alt = toko.nama || 'Logo Toko';
        previewBox.appendChild(img);
      }
      const removeBtn = document.getElementById('btn-remove-logo');
      if (removeBtn) removeBtn.disabled = false;
      await window.refreshTopbar?.();
      showToast('Logo toko disimpan', 'success');
    } catch (err) {
      showToast('Gagal memuat logo: ' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  };

  document.getElementById('form-toko').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    const nama = form.nama.value.trim();
    await put('meta', {
      key: 'toko',
      value: {
        nama,
        alamat: form.alamat.value.trim(),
        telp: form.telp.value.trim(),
        rekening: form.rekening.value.trim()
      }
    });
    const sum = document.getElementById('meta-summary-toko');
    if (sum) sum.textContent = nama || 'Belum diisi';
    await window.refreshTopbar?.();
    showToast('Identitas toko disimpan', 'success');
  };

  const printMethodSelect = document.getElementById('select-print-method');
  const desktopPrinterBox = document.getElementById('desktop-printer-settings');
  if (printMethodSelect && desktopPrinterBox) {
    printMethodSelect.addEventListener('change', () => {
      desktopPrinterBox.style.display = (desktopMode || printMethodSelect.value === 'tauri-escpos') ? 'block' : 'none';
    });
  }
  const winPrinterSelect = document.getElementById('select-windows-printer');
  const winPrinterInput = document.getElementById('input-windows-printer-name');
  if (winPrinterSelect && winPrinterInput) {
    winPrinterSelect.addEventListener('change', () => {
      if (winPrinterSelect.value) winPrinterInput.value = winPrinterSelect.value;
    });
  }
  if (desktopMode) {
    refreshWindowsPrinterDropdown().catch(() => {});
  }

  document.getElementById('form-printer').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    await put('meta', { key: 'printerEnabled', value: form.printerEnabled.checked });
    await put('meta', { key: 'printerWidth', value: form.printerWidth.value });
    await put('meta', { key: 'drawerEnabled', value: form.drawerEnabled.checked });
    await put('meta', { key: 'printMethod', value: form.printMethod.value });
    if (form.printerName) {
      await put('meta', { key: 'printerName', value: form.printerName.value.trim() });
    }
    const sum = document.getElementById('meta-summary-printer');
    if (sum) sum.textContent = `${form.printerEnabled.checked ? 'Aktif' : 'Preview'} · ${form.printerWidth.value}mm · ${form.printMethod.value}`;
    showToast('Pengaturan printer disimpan', 'success');
  };

  // Handler import pelanggan (CSV / JSON)
  const btnImportPelanggan = document.getElementById('btn-import-pelanggan');
  const statusImportPelanggan = document.getElementById('import-pelanggan-status');
  if (btnImportPelanggan) {
    btnImportPelanggan.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,.csv,.txt,application/json,text/csv';
      input.onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        btnImportPelanggan.disabled = true;
        try {
          const text = await file.text();
          const { valid, errors } = parseImportPelanggan(text, file.name);
          if (valid.length === 0) {
            const detail = errors[0]?.reason ? ` (${errors[0].reason})` : '';
            const msg = `Tidak ada data pelanggan valid untuk diimport${detail}.`;
            if (statusImportPelanggan) {
              statusImportPelanggan.style.display = 'block';
              statusImportPelanggan.style.background = 'var(--danger-soft)';
              statusImportPelanggan.style.color = 'var(--danger)';
              statusImportPelanggan.textContent = msg;
            }
            showToast(msg, 'error');
            return;
          }
          const res = await importPelangganBulk(valid);
          const errInfo = errors.length > 0 ? `, ${errors.length} error` : '';
          const msg = `Import pelanggan selesai: ${res.baru} baru, ${res.diperbarui} diperbarui, ${res.dilewati} dilewati${errInfo}.`;
          if (statusImportPelanggan) {
            statusImportPelanggan.style.display = 'block';
            statusImportPelanggan.style.background = 'var(--ok-soft)';
            statusImportPelanggan.style.color = '#047857';
            statusImportPelanggan.textContent = msg;
          }
          showToast(msg, 'success');
        } catch (err) {
          const msg = 'Gagal import pelanggan: ' + err.message;
          if (statusImportPelanggan) {
            statusImportPelanggan.style.display = 'block';
            statusImportPelanggan.style.background = 'var(--danger-soft)';
            statusImportPelanggan.style.color = 'var(--danger)';
            statusImportPelanggan.textContent = msg;
          }
          showToast(msg, 'error');
        } finally {
          btnImportPelanggan.disabled = false;
        }
      };
      input.click();
    });
  }

  document.getElementById('form-umum').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    const metode = ['tunai'];
    if (form.metodeQris.checked) metode.push('qris');
    if (form.metodeTransfer.checked) metode.push('transfer');
    if (form.metodeKartu.checked) metode.push('kartu');

    await put('meta', { key: 'resetStrukBulanan', value: form.resetStrukBulanan.checked });
    await put('meta', { key: 'metodeBayarAktif', value: metode });
    const sum = document.getElementById('meta-summary-umum');
    if (sum) sum.textContent = `${metode.join(', ').toUpperCase()} · Reset: ${form.resetStrukBulanan.checked ? 'Bulanan' : 'Terus'}`;
    showToast('Pengaturan umum & metode bayar disimpan', 'success');
  };

  const autoBackupSwitch = document.querySelector('#content-backup input[name="autoBackupOnShiftClose"]');
  if (autoBackupSwitch) {
    autoBackupSwitch.addEventListener('change', async (e) => {
      const enabled = Boolean(e.target.checked);
      await setAutoBackupOnShiftClose(enabled);
      await updateBackupSummaryMeta();
      showToast(enabled ? 'Auto-backup tutup shift diaktifkan' : 'Auto-backup tutup shift dimatikan', 'info');
    });
  }
}

window.initPengaturanUI = initPengaturanUI;
