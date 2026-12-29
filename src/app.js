// Bootstrap — init DB, routing, theme, sidebar rail, load UI modules
import { openDB, getByKey, put } from './data/db.js';
import { getShiftTerbuka } from './services/shiftService.js';
import { initKasirUI } from './ui/kasir.js';
import './ui/riwayat-penjualan.js'; // expose window.showRiwayatPenjualan
import './ui/delivery-list.js'; // expose window.showDeliveryList
import { initPelangganUI } from './ui/pelanggan.js';
import { initProdukUI } from './ui/produk.js';
import { initBarangMasukUI } from './ui/barang-masuk.js';
import { initStokUI } from './ui/stok.js';
import { initShiftUI } from './ui/shift.js';
import { initKasUI } from './ui/kas.js';
import { initLaporanUI } from './ui/laporan.js';
import { initPengaturanUI } from './ui/pengaturan.js';
import { initKeyboardShortcuts, bindTabNavigation, registerShortcut, focusElement } from './ui/keyboardShortcuts.js';
import { loadSavedTheme, cycleTheme, getStoreInitials } from './ui/theme.js';
import { isBackupOverdue, performBackup } from './services/backupService.js';
import { isDesktopApp, checkDesktopUpdate, installDesktopUpdate } from './services/desktopBridge.js';
import { showToast } from './ui/utils.js';

let pendingDesktopUpdate = null;
let pendingPwaReload = false;
let desktopUpdateCheckBusy = false;

function showDesktopUpdatePill(info) {
  pendingDesktopUpdate = info || null;
  if (info?.version) pendingPwaReload = false;
  const btn = document.getElementById('btn-desktop-update');
  if (!btn) return;
  if (info?.version) {
    btn.style.display = 'inline-flex';
    btn.disabled = false;
    btn.textContent = `Update v${info.version}`;
    btn.title = 'Klik untuk update dan restart aplikasi desktop';
  } else if (!pendingPwaReload) {
    btn.style.display = 'none';
  }
}
window.setDesktopUpdateAvailable = showDesktopUpdatePill;

function showPwaUpdatePill() {
  if (pendingDesktopUpdate?.version) return;
  pendingPwaReload = true;
  const btn = document.getElementById('btn-desktop-update');
  if (!btn) return;
  btn.style.display = 'inline-flex';
  btn.disabled = false;
  btn.textContent = 'Update Siap (Muat Ulang)';
  btn.title = 'Versi web/PWA terbaru sudah terunduh — klik untuk memuat ulang';
}

function syncNetworkStatusPill() {
  const pill = document.getElementById('topbar-network-pill');
  if (!pill) return;
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  pill.style.display = isOffline ? 'inline-flex' : 'none';
}

async function runDesktopUpdateCheck({ notify = false } = {}) {
  if (!isDesktopApp()) return;
  if (desktopUpdateCheckBusy || pendingDesktopUpdate?.version) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  desktopUpdateCheckBusy = true;
  try {
    const info = await checkDesktopUpdate();
    if (info?.version) {
      showDesktopUpdatePill(info);
      if (notify) {
        showToast(`Update aplikasi v${info.version} tersedia — klik tombol Update di pojok kanan atas`, 'info');
      }
    }
  } catch {
    // Senyap bila offline atau endpoint belum terjangkau
  } finally {
    desktopUpdateCheckBusy = false;
  }
}

const TAB_TITLES = {
  kasir: 'Kasir',
  pelanggan: 'Pelanggan',
  produk: 'Produk',
  'barang-masuk': 'Barang Masuk',
  stok: 'Stok',
  shift: 'Shift',
  kas: 'Kas',
  laporan: 'Laporan',
  pengaturan: 'Pengaturan',
};

function setSidebarExpanded(expanded, { persist = false } = {}) {
  const sidebar = document.getElementById('sidebar');
  if (sidebar) sidebar.classList.toggle('expanded', Boolean(expanded));
  if (!persist) return;
  try {
    localStorage.setItem('pos_sidebar_expanded', expanded ? '1' : '0');
  } catch {
    // Abaikan jika storage dibatasi
  }
  put('meta', { key: 'sidebarExpanded', value: Boolean(expanded) }).catch(() => {});
}

function setShortcutModalOpen(open) {
  const modal = document.getElementById('shortcut-modal');
  if (!modal) return;
  modal.hidden = !open;
}

// Event delegation untuk tombol dinamis. Hindari inline onclick + interpolasi data user.
function initDynamicActions() {
  document.getElementById('shortcut-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'shortcut-modal') setShortcutModalOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const modal = document.getElementById('shortcut-modal');
    if (modal && !modal.hidden) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setShortcutModalOpen(false);
    }
  }, true);

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action-global]');
    if (!el) return;
    const action = el.dataset.actionGlobal;
    const value = el.dataset.value;
    const value2 = el.dataset.value2;
    if (action === 'goto-shift') document.querySelector('.tab-btn[data-tab="shift"]')?.click();
    if (action === 'toggle-shortcut-help') {
      const modal = document.getElementById('shortcut-modal');
      setShortcutModalOpen(Boolean(modal?.hidden));
    }
    if (action === 'close-shortcut-help') setShortcutModalOpen(false);
    if (action === 'toggle-sidebar') {
      const sidebar = document.getElementById('sidebar');
      setSidebarExpanded(!sidebar?.classList.contains('expanded'), { persist: true });
    }
    if (action === 'cycle-theme') {
      const next = await cycleTheme();
      showToast(`Tema: ${next.name} (${next.mode})`, 'info');
      if (document.querySelector('.tab-panel[data-panel="pengaturan"]')?.classList.contains('active')) {
        window.syncThemeCardsUI?.(next.id);
      }
    }
    if (action === 'install-desktop-update') {
      if (el.disabled) return;
      if (pendingPwaReload && !pendingDesktopUpdate?.version) {
        window.location.reload();
        return;
      }
      if (!pendingDesktopUpdate?.version) return;
      const ok = confirm(
        `Update POS Retail UMKM ke v${pendingDesktopUpdate.version}?\n\n` +
        'Aplikasi akan mengunduh pembaruan (~2 MB) dan restart otomatis. Data transaksi & pelanggan tetap aman.'
      );
      if (!ok) return;
      el.disabled = true;
      const prevText = el.textContent;
      el.textContent = 'Mengunduh…';
      try {
        await installDesktopUpdate();
      } catch (err) {
        el.disabled = false;
        el.textContent = prevText;
        showToast('Gagal update aplikasi: ' + err.message, 'error');
      }
    }
    if (action === 'quick-backup') {
      if (el.disabled) return;
      el.disabled = true;
      try {
        const res = await performBackup({ label: 'manual' });
        const msg = res.method === 'folder'
          ? `Backup tersimpan ke folder "${res.folderName}" (${res.filename})`
          : `Backup terunduh: ${res.filename}`;
        showToast(msg, 'success');
        await refreshTopbar();
        if (document.querySelector('.tab-panel[data-panel="pengaturan"]')?.classList.contains('active')) {
          window.initPengaturanUI?.();
        }
      } catch (err) {
        showToast('Gagal backup: ' + err.message, 'error');
      } finally {
        el.disabled = false;
      }
    }
    if (action === 'back-kasir') window.initKasirUI();
    if (action === 'show-opname') window.showOpnameStok();
    if (action === 'show-form-barang-masuk') window.showFormBarangMasuk();
    if (action === 'tambah-item-bm') window.tambahItem();
    if (action === 'simpan-barang-masuk') window.simpanBarangMasuk();
    if (action === 'back-barang-masuk') window.initBarangMasukUI();
    if (action === 'back-stok') window.initStokUI();
    if (action === 'edit-produk') window.editProduk(value);
    if (action === 'hapus-produk') window.hapusProduk(value);
    if (action === 'lihat-mutasi') window.lihatMutasi(value, decodeURIComponent(value2));
    if (action === 'simpan-opname') window.simpanOpname(value, Number(value2));
    if (action === 'reprint') window.reprintStruk(value);
    if (action === 'void-transaksi') window.voidTransaksi(value, value2);
    if (action === 'hapus-item-bm') window.hapusItemBarangMasuk(Number(value));
  });
}

// Tab routing
function initTabs() {
  const tabs = document.querySelectorAll('.tab-btn');
  const panels = document.querySelectorAll('.tab-panel');

  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;

      tabs.forEach((t) => t.classList.remove('active'));
      btn.classList.add('active');

      panels.forEach((p) => {
        if (p.dataset.panel === target) {
          p.classList.add('active');
        } else {
          p.classList.remove('active');
        }
      });

      const titleEl = document.getElementById('context-page-title');
      if (titleEl) titleEl.textContent = TAB_TITLES[target] || 'Kasir';

      if (target === 'kasir') initKasirUI();
      if (target === 'pelanggan') initPelangganUI();
      if (target === 'produk') initProdukUI();
      if (target === 'barang-masuk') initBarangMasukUI();
      if (target === 'stok') initStokUI();
      if (target === 'shift') initShiftUI();
      if (target === 'kas') initKasUI();
      if (target === 'laporan') initLaporanUI();
      if (target === 'pengaturan') initPengaturanUI();
      refreshTopbar();
    });
  });
}

function startContextClock() {
  const update = () => {
    const el = document.getElementById('context-clock');
    if (!el) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    el.textContent = `${hh}:${mm}`;
  };
  update();
  setInterval(update, 30000);
}

export async function refreshTopbar() {
  try {
    const [tokoRec, logoRec, backupRec, shiftAktif] = await Promise.all([
      getByKey('meta', 'toko'),
      getByKey('meta', 'tokoLogo'),
      getByKey('meta', 'backupTerakhir'),
      getShiftTerbuka(),
    ]);
    const storeName = tokoRec?.value?.nama || 'POS Retail';

    const storeEl = document.getElementById('topbar-store-name');
    if (storeEl) storeEl.textContent = storeName;
    const sideStoreEl = document.getElementById('sidebar-store-name');
    if (sideStoreEl) sideStoreEl.textContent = storeName;

    const logoSlot = document.getElementById('brand-logo-slot');
    const logoDataUrl = typeof logoRec?.value === 'string' && /^data:image\/(png|jpe?g|webp);base64,/i.test(logoRec.value)
      ? logoRec.value
      : '';
    if (logoSlot) {
      if (logoDataUrl) {
        logoSlot.innerHTML = '';
        const img = document.createElement('img');
        img.src = logoDataUrl;
        img.alt = storeName;
        logoSlot.appendChild(img);
      } else {
        logoSlot.textContent = getStoreInitials(storeName);
      }
    }

    const pill = document.getElementById('topbar-shift-pill');
    const text = document.getElementById('topbar-shift-text');
    const dot = document.getElementById('rail-shift-dot');
    if (pill && text) {
      if (shiftAktif) {
        pill.className = 'shift-pill shift-pill--open';
        text.textContent = `Shift: ${shiftAktif.kasir}`;
      } else {
        pill.className = 'shift-pill shift-pill--closed';
        text.textContent = 'Shift Tutup';
      }
    }
    if (dot) {
      dot.classList.toggle('is-open', Boolean(shiftAktif));
    }

    const backupPill = document.getElementById('topbar-backup-pill');
    if (backupPill) {
      const lastBackup = Number(backupRec?.value) || 0;
      if (isBackupOverdue(lastBackup)) {
        backupPill.style.display = 'inline-flex';
        backupPill.textContent = lastBackup > 0 ? 'Backup >24j' : 'Belum Backup';
      } else {
        backupPill.style.display = 'none';
      }
    }
  } catch (err) {
    console.warn('refreshTopbar gagal:', err);
  }
}
window.refreshTopbar = refreshTopbar;

// Init app
(async function () {
  try {
    await openDB();
    console.log('✓ IndexedDB siap');

    await loadSavedTheme();

    let expanded = false;
    try {
      const rec = await getByKey('meta', 'sidebarExpanded');
      if (rec && typeof rec.value === 'boolean') {
        expanded = rec.value;
      } else if (typeof localStorage !== 'undefined') {
        expanded = localStorage.getItem('pos_sidebar_expanded') === '1';
      }
    } catch {
      expanded = false;
    }
    setSidebarExpanded(expanded);

    initTabs();
    initDynamicActions();
    initKeyboardShortcuts();
    bindTabNavigation();
    startContextClock();

    // Global bantuan shortcut (Alt+F1 / ?) & fokus cepat pencarian produk
    const toggleHelp = () => {
      const modal = document.getElementById('shortcut-modal');
      if (!modal) return;
      if (!modal.hidden) {
        setShortcutModalOpen(false);
        return;
      }
      const otherModalOpen = Boolean(
        document.querySelector('.pos-modal-backdrop, [role="dialog"][aria-modal="true"]:not(#shortcut-modal):not([hidden])')
      );
      if (otherModalOpen) return;
      setShortcutModalOpen(true);
    };
    registerShortcut('alt+f1', toggleHelp, { allowInInput: true });
    registerShortcut('?', toggleHelp, { onlyOutsideInput: true });
    registerShortcut('shift+?', toggleHelp, { onlyOutsideInput: true });
    registerShortcut('/', () => { focusElement('#input-search-produk'); }, { tab: 'kasir' });
    registerShortcut('ctrl+k', () => { focusElement('#input-search-produk'); }, { tab: 'kasir', allowInInput: true });

    await refreshTopbar();
    syncNetworkStatusPill();
    window.addEventListener('online', () => {
      syncNetworkStatusPill();
      runDesktopUpdateCheck({ notify: true });
    });
    window.addEventListener('offline', syncNetworkStatusPill);
    initKasirUI();

    if (isDesktopApp()) {
      setTimeout(() => runDesktopUpdateCheck({ notify: true }), 3000);
      setInterval(() => runDesktopUpdateCheck({ notify: false }), 60 * 60 * 1000);
    } else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController) {
          showPwaUpdatePill();
          showToast('Versi baru siap — klik "Update Siap (Muat Ulang)" di pojok kanan atas', 'info');
        }
      });
    }
  } catch (err) {
    console.error('Gagal init app:', err);
    alert('Gagal membuka database. Cek console.');
  }
})();
