// UI Kasir — Olsera POS V2 Layout (auto-delivery, action icon strip, kategori bawah, keyboard-first)
import { cariByBarcode, listProduk } from '../services/productService.js';
import { simpanPenjualan, getPenjualan } from '../services/saleService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { cetakStruk } from '../services/printService.js';
import { buatPendingDelivery, countPendingDelivery, updatePendingDelivery, getPendingDelivery, lunasiPendingDelivery } from '../services/deliveryOrderService.js';
import { listPenjualan } from '../services/saleService.js';
import { resolveHargaProduk, getNextWholesaleTier } from '../core/wholesale.js';
import { filterAndSortProducts, computeTopProductCounts, extractCategories } from '../core/productSearch.js';
import {
  listHeldOrders,
  countHeldOrders,
  saveHeldOrder,
  takeHeldOrder
} from '../services/holdOrderService.js';
import { getByKey } from '../data/db.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { registerShortcut, focusElement } from './keyboardShortcuts.js';
import { hitungTotalTagihan, validateDeliveryInput, hitungDiskonNota } from '../core/checkout.js';
import { openCustomerDeliveryModal } from './customer-delivery-modal.js';
import { openCheckoutModal, openTransactionDoneModal } from './checkout-modal.js';
import { openItemEditModal } from './item-edit-modal.js';
import { openHoldOrdersModal } from './hold-orders-modal.js';
import { showInvoiceModal } from './invoice-modal.js';
import { escapeHtml, formatRupiah, showToast } from './utils.js';

const PREF_CART_SIDE = 'pos_kasir_cart_side';
const PREF_CATALOG_VIEW = 'pos_kasir_catalog_view';
const PREF_CATALOG_SORT = 'pos_kasir_catalog_sort';
const DISKON_MODAL_ID = 'diskon-nota-modal';

function readCatalogSortPref() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(PREF_CATALOG_SORT) === 'terlaris'
      ? 'terlaris'
      : 'az';
  } catch {
    return 'az';
  }
}

function saveCatalogSortPref(mode) {
  try {
    localStorage.setItem(PREF_CATALOG_SORT, mode === 'terlaris' ? 'terlaris' : 'az');
  } catch {
    // Abaikan jika storage dibatasi
  }
}

function readCartSidePref() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(PREF_CART_SIDE) === 'right'
      ? 'right'
      : 'left';
  } catch {
    return 'left';
  }
}

function readCatalogViewPref() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(PREF_CATALOG_VIEW) === 'list'
      ? 'list'
      : 'grid';
  } catch {
    return 'grid';
  }
}

function saveCatalogViewPref(view) {
  try {
    localStorage.setItem(PREF_CATALOG_VIEW, view === 'list' ? 'list' : 'grid');
  } catch {
    // Abaikan jika storage dibatasi
  }
}

function formatHargaRingkas(val) {
  const n = Math.round(Number(val) || 0);
  return n.toLocaleString('id-ID');
}

function createEmptyDeliveryForm() {
  return {
    customerId: null,
    nama: '',
    telepon: '',
    alamat: '',
    kurir: 'Kurir Lokal',
    resi: '',
    catatan: '',
    ongkir: 0
  };
}

let keranjang = [];
let shiftAktif = null;
let produkList = [];
let metodeBayarAktif = ['tunai', 'qris'];
let selectedResultIndex = -1;
let activeCartIndex = -1;
let lastSaleId = null;
let kasirRendered = false;
let quickActionBusy = false;
let diskonNota = 0;
let hideZeroStock = (() => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('pos_hide_zero_stock') === '1';
  } catch {
    return false;
  }
})();
let catalogView = readCatalogViewPref(); // 'grid' | 'list'
let catalogSortMode = readCatalogSortPref(); // 'az' | 'terlaris'
let topProductCounts = new Map();
let topProductCountsLoaded = false;
let cartSide = readCartSidePref(); // 'left' (default ala OlseraPOS V2) | 'right'
let editingPendingOrder = null; // { id, noOrder } | null
let lastFlashedProdukId = null;
let flashClearTimer = null;
let kasirMode = 'sell'; // 'sell' | 'check'
let priceCheckProduk = null;
let selectedKategori = 'Semua';
let catalogLimit = 120;
let searchDebounceTimer = null;
let scannerBurstBound = false;
let scannerBuffer = '';
let scannerLastKeyTime = 0;

// State Delivery (otomatis aktif saat pelanggan + alamat atau ongkir > 0 diisi)
let deliveryForm = createEmptyDeliveryForm();

function isDeliveryActive() {
  const hasCustomerAndAddr = Boolean(
    String(deliveryForm.nama || '').trim() && String(deliveryForm.alamat || '').trim()
  );
  const hasOngkir = Number(deliveryForm.ongkir || 0) > 0;
  return hasCustomerAndAddr || hasOngkir;
}

function hasAnyCustomerDraft() {
  return Boolean(
    deliveryForm.customerId ||
    String(deliveryForm.nama || '').trim() ||
    String(deliveryForm.alamat || '').trim() ||
    Number(deliveryForm.ongkir || 0) > 0
  );
}

function getOrderMode() {
  return isDeliveryActive() ? 'delivery' : 'walkin';
}

async function loadMetodeBayarAktif() {
  const saved = (await getByKey('meta', 'metodeBayarAktif'))?.value;
  const valid = Array.isArray(saved) && saved.length > 0 ? saved : ['tunai', 'qris'];
  metodeBayarAktif = valid.includes('tunai') ? valid : ['tunai', ...valid];
}

function isAnyModalOpen() {
  const shortcutModal = document.getElementById('shortcut-modal');
  if (shortcutModal && !shortcutModal.hidden) return true;
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden])'));
}

export async function initKasirUI() {
  const shiftTerbaru = await getShiftTerbuka();

  if (!shiftTerbaru) {
    kasirRendered = false;
    shiftAktif = null;
    renderGuardShift();
    return;
  }

  const shiftSama = shiftAktif && shiftAktif.id === shiftTerbaru.id;
  if (!shiftSama) {
    keranjang = [];
    lastSaleId = null;
    diskonNota = 0;
    deliveryForm = createEmptyDeliveryForm();
    editingPendingOrder = null;
    shiftAktif = shiftTerbaru;
  }

  produkList = await listProduk({ aktif: true });
  await loadMetodeBayarAktif();
  if (catalogSortMode === 'terlaris' && !topProductCountsLoaded) {
    loadTopProductCountsAsync();
  }

  if (kasirRendered && document.getElementById('input-search-produk')) {
    cartSide = readCartSidePref();
    catalogView = readCatalogViewPref();
    catalogSortMode = readCatalogSortPref();
    const kasirRoot = document.getElementById('kasir-root');
    if (kasirRoot) kasirRoot.classList.toggle('kasir-layout--cart-right', cartSide === 'right');
    bindKasirPanelDelegation();
    syncHeaderCustomerUI();
    syncEditBannerUI();
    syncCatalogViewUI();
    syncSortUI();
    syncStockFilterUI();
    syncKasirModeUI();
    renderCategoryStrip();
    renderPriceCheckCard();
    renderProdukGrid(document.getElementById('input-search-produk')?.value.trim() || '');
    renderKeranjang();
    refreshDeliveryBadge();
    if (!isAnyModalOpen()) {
      document.getElementById('input-search-produk')?.focus();
    }
  } else {
    cartSide = readCartSidePref();
    catalogView = readCatalogViewPref();
    catalogSortMode = readCatalogSortPref();
    await renderKasir();
    kasirRendered = true;
  }

  initKasirShortcuts();
  initGlobalBarcodeScannerListener();
}

function loadTopProductCountsAsync() {
  if (topProductCountsLoaded) return;
  const now = Date.now();
  const dariTanggal = now - 30 * 86400000;
  listPenjualan({ dariTanggal, sampaiTanggal: now, includeVoid: false })
    .then((sales) => {
      topProductCounts = computeTopProductCounts(sales, 30, now);
      topProductCountsLoaded = true;
      if (catalogSortMode === 'terlaris' && document.getElementById('produk-grid')) {
        const q = document.getElementById('input-search-produk')?.value.trim() || '';
        renderProdukGrid(q);
      }
    })
    .catch(() => {
      // Abaikan secara senyap jika statistik belum tersedia
    });
}

function bindKasirPanelDelegation() {
  const panel = document.querySelector('[data-panel="kasir"]');
  if (!panel || panel.dataset.kasirEventsBound === '1') return;
  panel.dataset.kasirEventsBound = '1';

  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const index = btn.dataset.index !== undefined ? parseInt(btn.dataset.index, 10) : null;

    if (action === 'riwayat') window.showRiwayatPenjualan();
    if (action === 'delivery-list') window.showDeliveryList?.();
    if (action === 'open-customer') openDeliveryModal();
    if (action === 'open-ongkir') openDeliveryModal({ focusField: 'ongkir' });
    if (action === 'clear-delivery') clearDeliveryForm();
    if (action === 'open-diskon') openDiskonNotaModal();
    if (action === 'preview-invoice') previewDraftInvoice();
    if (action === 'open-checkout') openCheckout();
    if (action === 'set-kasir-mode') {
      kasirMode = btn.dataset.mode === 'check' ? 'check' : 'sell';
      if (kasirMode !== 'check') priceCheckProduk = null;
      syncKasirModeUI();
      renderPriceCheckCard();
      focusElement('#input-search-produk');
    }
    if (action === 'price-check-add') {
      const p = produkList.find(x => x.id === btn.dataset.produkId) || priceCheckProduk;
      if (p) {
        tambahKeKeranjang(p);
        showToast(`Ditambahkan: ${p.nama}`, 'success');
      }
      priceCheckProduk = null;
      renderPriceCheckCard();
      focusElement('#input-search-produk');
    }
    if (action === 'price-check-close') {
      priceCheckProduk = null;
      renderPriceCheckCard();
      focusElement('#input-search-produk');
    }
    if (action === 'select-kategori') {
      selectedKategori = btn.dataset.kategori || 'Semua';
      catalogLimit = catalogView === 'list' ? 150 : 120;
      selectedResultIndex = -1;
      renderCategoryStrip();
      const q = document.getElementById('input-search-produk')?.value.trim() || '';
      renderProdukGrid(q);
    }
    if (action === 'load-more-catalog') {
      catalogLimit += catalogView === 'list' ? 150 : 120;
      const q = document.getElementById('input-search-produk')?.value.trim() || '';
      renderProdukGrid(q);
    }
    if (action === 'apply-nudge') {
      const targetQty = Number(btn.dataset.targetQty);
      const it = keranjang[index];
      if (it && Number.isSafeInteger(targetQty) && targetQty > it.qty) {
        it.qty = targetQty;
        it.hargaManual = false;
        const produk = produkList.find(p => p.id === it.produkId);
        applyWholesalePrice(it, produk);
        recalcCartItem(it);
        triggerCartFlash(it.produkId);
        renderKeranjang();
        focusElement('#input-search-produk');
      }
    }
    if (action === 'hold-or-list') handleHoldOrList();
    if (action === 'open-hold-list') openHoldList();
    if (action === 'reset-keranjang') resetKeranjang();
    if (action === 'save-edit-delivery') saveEditedPendingDelivery();
    if (action === 'cancel-edit-delivery') cancelEditPendingDelivery();
    if (action === 'cetak-ulang') cetakUlang();
    if (action === 'edit-item') openEditItem(index);
    if (action === 'qty-minus') ubahQty(index, -1);
    if (action === 'qty-plus') ubahQty(index, 1);
    if (action === 'toggle-sort') {
      catalogSortMode = catalogSortMode === 'terlaris' ? 'az' : 'terlaris';
      saveCatalogSortPref(catalogSortMode);
      selectedResultIndex = -1;
      syncSortUI();
      if (catalogSortMode === 'terlaris' && !topProductCountsLoaded) {
        loadTopProductCountsAsync();
      }
      const q = document.getElementById('input-search-produk')?.value.trim() || '';
      renderProdukGrid(q);
    }
    if (action === 'toggle-zero-stock') {
      hideZeroStock = !hideZeroStock;
      try {
        localStorage.setItem('pos_hide_zero_stock', hideZeroStock ? '1' : '0');
      } catch {
        // Abaikan jika storage dibatasi
      }
      catalogLimit = catalogView === 'list' ? 150 : 120;
      selectedResultIndex = -1;
      syncStockFilterUI();
      const q = document.getElementById('input-search-produk')?.value.trim() || '';
      renderProdukGrid(q);
    }
    if (action === 'catalog-view') {
      setCatalogView(btn.dataset.view === 'list' ? 'list' : 'grid');
    }
    if (action === 'produk-row') {
      const produk = produkList.find(p => p.id === btn.dataset.produkId);
      if (!produk) return;
      if (kasirMode === 'check') {
        priceCheckProduk = produk;
        renderPriceCheckCard();
      } else {
        tambahKeKeranjangDanRefocus(produk);
      }
    }
  });
}

function renderGuardShift() {
  const container = document.querySelector('[data-panel="kasir"]');
  container.innerHTML = `
    <div style="margin:auto; max-width:440px; width:100%;">
      <div class="card text-center" style="padding:2rem;">
        <div class="badge badge-warning mb-1">Shift Belum Dibuka</div>
        <h2 style="font-size:20px; margin:8px 0 6px;">Mulai Shift Kasir Terlebih Dahulu</h2>
        <p class="page-subtitle" style="margin-bottom:1.25rem;">
          Setiap transaksi penjualan terikat pada shift aktif agar kas laci dan laporan akurat.
        </p>
        <button class="primary" id="btn-goto-shift" style="width:100%; padding:12px;">Buka Shift Sekarang</button>
      </div>
    </div>
  `;
  container.querySelector('#btn-goto-shift').onclick = () =>
    document.querySelector('[data-tab="shift"]')?.click();
}

async function renderKasir() {
  const container = document.querySelector('[data-panel="kasir"]');
  container.innerHTML = `
    <div id="kasir-root" class="kasir-layout kasir-layout--olsera ${cartSide === 'right' ? 'kasir-layout--cart-right' : ''}">
      <!-- PANEL KIRI (~400px, default ala Olsera POS V2): KERANJANG & AKSI -->
      <div id="kasir-cart-col" class="kasir-col kasir-cart-col kasir-olsera-cart-col">
        <div class="kasir-olsera-sheet">
          <!-- 1. Header 1 baris (~44px) -->
          <div class="kasir-olsera-head">
            <button
              type="button"
              id="btn-olsera-customer"
              class="kasir-olsera-icon-btn"
              data-action="open-customer"
              title="Daftar Pelanggan &amp; Delivery (F3)"
              aria-label="Daftar Pelanggan &amp; Delivery">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                <circle cx="12" cy="7" r="4"></circle>
              </svg>
            </button>

            <div id="kasir-order-title-slot" class="kasir-olsera-title-slot"></div>

            <button
              type="button"
              id="btn-olsera-hold"
              class="kasir-olsera-icon-btn kasir-olsera-hold-btn"
              data-action="hold-or-list"
              title="Parkir pesanan saat ini / Lihat pesanan diparkir (Ctrl+N)"
              aria-label="Parkir pesanan saat ini / Lihat pesanan diparkir">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19"></line>
                <line x1="5" y1="12" x2="19" y2="12"></line>
              </svg>
              <span id="badge-held-orders" class="kasir-icon-badge" style="display:none;">0</span>
            </button>
          </div>

          <!-- 1b. Strip delivery ringkas (hanya tampil bila delivery aktif) -->
          <div id="kasir-delivery-strip" class="kasir-delivery-strip" style="display:none;"></div>

          <!-- 2. Header Tabel Gelap Kontras -->
          <div class="kasir-olsera-thead" aria-hidden="true">
            <span class="kot-item">Item</span>
            <span class="kot-qty">Qty</span>
            <span class="kot-total">Jumlah</span>
          </div>

          <!-- 2a. Banner mode edit pending delivery (hanya tampil bila aktif) -->
          <div id="kasir-edit-banner" class="kasir-edit-banner" style="display:none;"></div>

          <!-- 2b. Bar pengingat 1-klik pesanan diparkir (hanya tampil bila ada) -->
          <div id="kasir-held-bar" class="kasir-held-bar" style="display:none;">
            <span class="kasir-held-bar-info">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9"></circle>
                <polyline points="12 7 12 12 15 14"></polyline>
              </svg>
              <span id="kasir-held-bar-text">0 pesanan diparkir</span>
            </span>
            <button type="button" class="kasir-held-bar-btn" data-action="open-hold-list">Lihat / Lanjutkan</button>
          </div>

          <!-- 3. Area Item Keranjang + Ringkasan Tipis (flex: 1 putih bersih) -->
          <div class="kasir-olsera-body">
            <div id="keranjang-content" class="kasir-cart-scroll" tabindex="-1" aria-label="Daftar item pesanan"></div>

            <div id="kasir-olsera-meta" class="kasir-olsera-meta">
              <div class="kom-row">
                <span>Jumlah Item</span>
                <span id="label-jumlah-item" class="num kom-val">0</span>
              </div>
              <div id="row-summary-diskon" class="kom-row" style="display:none;">
                <span>Diskon Nota</span>
                <span id="label-summary-diskon" class="num kom-val kom-val--warn">-Rp 0</span>
              </div>
              <div id="row-summary-ongkir" class="kom-row" style="display:none;">
                <span>Ongkos Kirim</span>
                <span id="label-summary-ongkir" class="num kom-val kom-val--accent">Rp 0</span>
              </div>
              <div class="kom-row kom-row--kasir">
                <span>Dilayani Oleh</span>
                <span id="label-dilayani-oleh" class="kom-val">${escapeHtml(shiftAktif?.kasir || '-')}</span>
              </div>
            </div>
          </div>

          <!-- Error & Cetak Ulang (hanya tampil bila perlu) -->
          <div id="kasir-inline-error" class="inline-error kasir-olsera-error" style="display:none;"></div>
          <div id="after-sale-actions" class="kasir-olsera-reprint-wrap" style="display:none;">
            <button type="button" data-action="cetak-ulang" class="kasir-reprint-btn" title="Cetak Ulang Struk Terakhir (F10 / Ctrl+P)">
              Cetak Ulang Struk Terakhir <span class="shortcut-hint">F10 / Ctrl+P</span>
            </button>
          </div>

          <!-- 4. Action Icon Strip Bulat ala Olsera POS V2 -->
          <div class="kasir-action-strip" role="toolbar" aria-label="Aksi pesanan">
            <div class="kasir-action-strip-left">
              <button type="button" class="kasir-circle-action" data-action="delivery-list" title="Order Pending / Delivery (Ctrl+L)">
                <span class="kasir-circle-icon">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                    <polyline points="14 2 14 8 20 8"></polyline>
                    <line x1="12" y1="18" x2="12" y2="12"></line>
                    <line x1="9" y1="15" x2="15" y2="15"></line>
                  </svg>
                  <span id="badge-pending-delivery" class="kasir-circle-badge" style="display:none;">0</span>
                </span>
                <span class="kasir-circle-label">Pending</span>
              </button>

              <button type="button" class="kasir-circle-action" data-action="riwayat" title="Riwayat Penjualan (Ctrl+H)">
                <span class="kasir-circle-icon">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3 3v5h5"></path>
                    <path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"></path>
                    <path d="M12 7v5l4 2"></path>
                  </svg>
                </span>
                <span class="kasir-circle-label">Riwayat</span>
              </button>

              <button type="button" id="btn-action-diskon" class="kasir-circle-action" data-action="open-diskon" title="Diskon Pesanan (F7)">
                <span class="kasir-circle-icon">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <line x1="19" y1="5" x2="5" y2="19"></line>
                    <circle cx="6.5" cy="6.5" r="2.5"></circle>
                    <circle cx="17.5" cy="17.5" r="2.5"></circle>
                  </svg>
                </span>
                <span class="kasir-circle-label">Diskon</span>
              </button>

              <button type="button" id="btn-action-ongkir" class="kasir-circle-action" data-action="open-ongkir" title="Ongkos Kirim &amp; Pelanggan (F8)">
                <span class="kasir-circle-icon">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="1" y="3" width="15" height="13"></rect>
                    <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
                    <circle cx="5.5" cy="18.5" r="2.5"></circle>
                    <circle cx="18.5" cy="18.5" r="2.5"></circle>
                  </svg>
                </span>
                <span class="kasir-circle-label">Ongkir</span>
              </button>

              <button type="button" class="kasir-circle-action" data-action="preview-invoice" title="Preview / Salin Invoice PNG Draft">
                <span class="kasir-circle-icon">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"></path>
                    <path d="M8 7h8"></path>
                    <path d="M8 11h8"></path>
                    <path d="M8 15h5"></path>
                  </svg>
                </span>
                <span class="kasir-circle-label">Invoice</span>
              </button>
            </div>

            <button type="button" class="kasir-circle-action kasir-circle-action--danger" data-action="reset-keranjang" title="Kosongkan Keranjang (Batal)">
              <span class="kasir-circle-icon kasir-circle-icon--danger">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </span>
              <span class="kasir-circle-label">Batal</span>
            </button>
          </div>

          <!-- 5. Tombol BAYAR HIJAU RAKSASA -->
          <button type="button" data-action="open-checkout" id="btn-checkout" class="kasir-btn-pay-olsera" title="Lakukan Pembayaran (Ctrl+Z / F9 / F12)">
            <span id="label-total" class="num kasir-btn-pay-amount">Rp 0</span>
            <span class="kasir-btn-pay-hint">BAYAR &middot; F12 / Ctrl+Z</span>
          </button>
        </div>
      </div>

      <!-- PANEL KANAN (~68-72%): KATALOG PRODUK + KATEGORI DI BAWAH -->
      <div id="kasir-catalog-col" class="kasir-col kasir-catalog-col kasir-olsera-catalog-col">
        <div class="kasir-olsera-catalog-card">
          <!-- Top Header Katalog (2 Baris Terstruktur) -->
          <div class="kasir-catalog-header">
            <div class="kasir-olsera-catalog-top">
              <div class="search-wrap kasir-olsera-search-wrap">
                <span class="search-icon" aria-hidden="true">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="11" cy="11" r="8"></circle>
                    <path d="m21 21-4.3-4.3"></path>
                  </svg>
                </span>
                <input
                  type="text"
                  id="input-search-produk"
                  placeholder="Cari produk atau scan barcode… (F4 / F5)"
                  autofocus>
              </div>

              <div class="kasir-mode-toggle" role="group" aria-label="Mode kasir">
                <button type="button" id="btn-mode-sell" class="kasir-mode-btn ${kasirMode === 'sell' ? 'active' : ''}" data-action="set-kasir-mode" data-mode="sell">Mode Jual</button>
                <button type="button" id="btn-mode-check" class="kasir-mode-btn ${kasirMode === 'check' ? 'active' : ''}" data-action="set-kasir-mode" data-mode="check">Cek Harga</button>
              </div>
            </div>

            <div class="kasir-catalog-subbar">
              <div class="kasir-subbar-left">
                <div class="view-toggle" role="group" aria-label="Tampilan katalog">
                  <button type="button" id="btn-view-grid" class="view-toggle-btn ${catalogView === 'grid' ? 'active' : ''}" data-action="catalog-view" data-view="grid" title="Tampilan Grid (Ctrl+G)" aria-label="Tampilan Grid" aria-pressed="${catalogView === 'grid'}">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3" y="3" width="7" height="7" rx="1"></rect>
                      <rect x="14" y="3" width="7" height="7" rx="1"></rect>
                      <rect x="3" y="14" width="7" height="7" rx="1"></rect>
                      <rect x="14" y="14" width="7" height="7" rx="1"></rect>
                    </svg>
                  </button>
                  <button type="button" id="btn-view-list" class="view-toggle-btn ${catalogView === 'list' ? 'active' : ''}" data-action="catalog-view" data-view="list" title="Tampilan List (Ctrl+G)" aria-label="Tampilan List" aria-pressed="${catalogView === 'list'}">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <line x1="8" y1="6" x2="21" y2="6"></line>
                      <line x1="8" y1="12" x2="21" y2="12"></line>
                      <line x1="8" y1="18" x2="21" y2="18"></line>
                      <circle cx="4" cy="6" r="1"></circle>
                      <circle cx="4" cy="12" r="1"></circle>
                      <circle cx="4" cy="18" r="1"></circle>
                    </svg>
                  </button>
                </div>

                <button
                  type="button"
                  id="btn-toggle-sort"
                  class="olsera-sort-btn ${catalogSortMode === 'terlaris' ? 'active' : ''}"
                  data-action="toggle-sort"
                  title="Urutkan produk: A-Z atau Terlaris (30 hari terakhir)"
                  aria-label="Urutkan produk"
                  aria-pressed="${catalogSortMode === 'terlaris'}">
                  ${catalogSortMode === 'terlaris' ? 'Terlaris' : 'A-Z'}
                </button>

                <button
                  type="button"
                  id="btn-toggle-zero-stock"
                  class="kasir-filter-icon-btn ${hideZeroStock ? 'active' : ''}"
                  data-action="toggle-zero-stock"
                  title="Filter stok &gt; 0 (sembunyikan stok kosong)"
                  aria-label="Sembunyikan produk stok 0"
                  aria-pressed="${hideZeroStock}">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon>
                  </svg>
                  <span>Stok &gt; 0</span>
                </button>

                <span class="kasir-scanner-pill" title="Scanner USB HID aktif otomatis saat layar Kasir terbuka">
                  <span class="kasir-scanner-dot" aria-hidden="true"></span>
                  <span>Scanner Siap</span>
                </span>
              </div>

              <span id="kasir-catalog-count" class="kasir-catalog-count num"></span>
            </div>
          </div>

          <!-- Strip Filter Kategori di atas produk -->
          <div id="kasir-cat-strip" class="kasir-cat-strip" role="tablist" aria-label="Filter kategori produk"></div>

          <!-- Hasil Cek Harga (hanya tampil saat Mode Cek Harga aktif dan produk dipilih/discan) -->
          <div id="kasir-price-check-host"></div>

          <!-- Area Produk (scrollable, latar netral/aksen lembut) -->
          <div id="produk-panel" class="kasir-olsera-produk-area" tabindex="-1" aria-label="Daftar produk">
            <div id="produk-grid" class="${catalogView === 'list' ? 'produk-list-wrap' : 'produk-grid produk-grid--olsera'}"></div>
          </div>

          <!-- Footer tombol Muat Lebih Banyak (hanya tampil jika masih ada produk tersembunyi) -->
          <div id="kasir-catalog-footer" class="kasir-catalog-footer" style="display:none;"></div>
        </div>
      </div>
    </div>
  `;

  bindKasirPanelDelegation();
  bindKasirInputs();
  syncHeaderCustomerUI();
  syncEditBannerUI();
  syncCatalogViewUI();
  syncSortUI();
  syncStockFilterUI();
  syncKasirModeUI();
  renderCategoryStrip();
  renderPriceCheckCard();
  renderProdukGrid();
  renderKeranjang();
  refreshDeliveryBadge();
}

function syncKasirModeUI() {
  const btnSell = document.getElementById('btn-mode-sell');
  const btnCheck = document.getElementById('btn-mode-check');
  if (btnSell) btnSell.classList.toggle('active', kasirMode === 'sell');
  if (btnCheck) btnCheck.classList.toggle('active', kasirMode === 'check');
}

function renderCategoryStrip() {
  const strip = document.getElementById('kasir-cat-strip');
  if (!strip) return;
  const cats = extractCategories(produkList);
  if (selectedKategori !== 'Semua' && !cats.some(c => c.toLowerCase() === selectedKategori.toLowerCase())) {
    selectedKategori = 'Semua';
  }
  const allCats = ['Semua', ...cats];
  strip.innerHTML = allCats.map(cat => {
    const isActive = cat.toLowerCase() === selectedKategori.toLowerCase();
    return `<button type="button" class="kasir-cat-chip ${isActive ? 'active' : ''}" data-action="select-kategori" data-kategori="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`;
  }).join('');
}

function renderPriceCheckCard() {
  const host = document.getElementById('kasir-price-check-host');
  if (!host) return;
  if (kasirMode !== 'check' || !priceCheckProduk) {
    host.innerHTML = '';
    return;
  }
  const p = priceCheckProduk;
  const tiers = Array.isArray(p.hargaGrosir) ? p.hargaGrosir : [];
  const stokVal = Number(p.stok || 0);
  const stokBadgeCls = stokVal <= 0 ? 'badge-danger' : stokVal <= (p.stokMin || 5) ? 'badge-warning' : 'badge-success';

  host.innerHTML = `
    <div class="kasir-price-check-card" aria-live="polite">
      <div class="kpc-head">
        <div>
          <span class="kpc-badge">Hasil Cek Harga</span>
          <div class="kpc-name">${escapeHtml(p.nama)}</div>
          <div class="kpc-meta">
            ${p.barcode ? `SKU/Barcode: <strong class="mono-code">${escapeHtml(p.barcode)}</strong> &middot; ` : ''}
            Kategori: ${escapeHtml(p.kategori || '-')} &middot;
            Stok: <span class="badge ${stokBadgeCls}">${stokVal} ${escapeHtml(p.satuan || 'pcs')}</span>
          </div>
        </div>
        <button type="button" class="secondary btn-sm" data-action="price-check-close">Tutup</button>
      </div>
      <div class="kpc-price-row">
        <span style="font-size:13px; color:var(--text-soft); font-weight:600;">Harga Ecer</span>
        <span class="kpc-price-main num">${formatRupiah(p.hargaJual)}</span>
      </div>
      ${tiers.length > 0 ? `
        <div class="kpc-tiers">
          ${tiers.map(t => `<span class="kpc-tier-pill num">&ge; ${t.minQty} ${escapeHtml(p.satuan || 'pcs')}: ${formatRupiah(t.harga)}</span>`).join('')}
        </div>
      ` : '<div style="font-size:12px; color:var(--text-mute);">Tidak ada tingkat harga grosir.</div>'}
      <div class="kpc-actions">
        <button type="button" class="primary btn-sm" data-action="price-check-add" data-produk-id="${escapeHtml(p.id)}">+ Tambah ke Keranjang</button>
      </div>
    </div>
  `;
}

async function handleBarcodeOrSearchEnter(query) {
  const q = String(query || '').trim();
  if (!q) return;

  const byBarcode = await cariByBarcode(q);
  if (byBarcode) {
    if (kasirMode === 'check') {
      priceCheckProduk = byBarcode;
      renderPriceCheckCard();
      const inputSearch = document.getElementById('input-search-produk');
      if (inputSearch) { inputSearch.value = ''; inputSearch.focus(); }
      return;
    }
    tambahKeKeranjangDanRefocus(byBarcode);
    return;
  }

  const byNama = filterAndSortProducts(produkList, {
    query: q,
    kategori: selectedKategori,
    hideZeroStock: false,
    sortMode: catalogSortMode,
    salesCountMap: topProductCounts
  })[0];
  if (byNama) {
    if (kasirMode === 'check') {
      priceCheckProduk = byNama;
      renderPriceCheckCard();
      const inputSearch = document.getElementById('input-search-produk');
      if (inputSearch) { inputSearch.value = ''; inputSearch.focus(); }
      return;
    }
    tambahKeKeranjangDanRefocus(byNama);
    return;
  }

  showInlineError(`Produk tidak ditemukan: ${q}`, 'search');
}

function initGlobalBarcodeScannerListener() {
  if (scannerBurstBound) return;
  scannerBurstBound = true;

  document.addEventListener('keydown', (e) => {
    const activeTab = document.querySelector('.tab-btn.active')?.dataset.tab;
    if (activeTab !== 'kasir' || isAnyModalOpen() || !document.getElementById('kasir-root')) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;

    const now = Date.now();
    const gap = now - scannerLastKeyTime;
    scannerLastKeyTime = now;

    if (e.key === 'Enter') {
      if (scannerBuffer.length >= 3 && gap < 120) {
        const scanned = scannerBuffer;
        scannerBuffer = '';
        e.preventDefault();
        e.stopImmediatePropagation();
        handleBarcodeOrSearchEnter(scanned);
      } else {
        // Cegah Enter liar menekan tombol destruktif Batal saat fokus tersangkut di sana
        if (e.target?.dataset?.action === 'reset-keranjang') {
          e.preventDefault();
        }
        scannerBuffer = '';
      }
      return;
    }

    if (e.key.length === 1) {
      if (gap > 50) {
        scannerBuffer = e.key;
      } else {
        scannerBuffer += e.key;
        // Cegah shortcut tunggal (-, +, /, ?, =) terpanggil di tengah burst scan barcode
        if (scannerBuffer.length >= 2) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      }
    }
  }, true);
}

function syncSortUI() {
  const btn = document.getElementById('btn-toggle-sort');
  if (!btn) return;
  const isTerlaris = catalogSortMode === 'terlaris';
  btn.classList.toggle('active', isTerlaris);
  btn.setAttribute('aria-pressed', String(isTerlaris));
  btn.textContent = isTerlaris ? 'Terlaris' : 'A-Z';
  btn.title = isTerlaris
    ? 'Urutan aktif: Terlaris 30 hari (klik untuk A-Z)'
    : 'Urutan aktif: A-Z (klik untuk Terlaris 30 hari)';
}

function syncEditBannerUI() {
  const banner = document.getElementById('kasir-edit-banner');
  if (!banner) return;
  if (!editingPendingOrder) {
    banner.style.display = 'none';
    banner.innerHTML = '';
    return;
  }
  banner.style.display = '';
  banner.innerHTML = `
    <span class="kasir-edit-banner-label">Mengedit <strong>${escapeHtml(editingPendingOrder.noOrder)}</strong></span>
    <span class="kasir-edit-banner-actions">
      <button type="button" class="primary" data-action="save-edit-delivery">Simpan Revisi</button>
      <button type="button" class="secondary" data-action="cancel-edit-delivery">Batal Edit</button>
    </span>
  `;
}

function syncStockFilterUI() {
  const btn = document.getElementById('btn-toggle-zero-stock');
  if (!btn) return;
  btn.classList.toggle('active', hideZeroStock);
  btn.setAttribute('aria-pressed', String(hideZeroStock));
  btn.title = hideZeroStock
    ? 'Filter aktif: hanya stok > 0 (klik untuk tampilkan semua)'
    : 'Filter stok > 0 (sembunyikan stok kosong)';
}

function bindKasirInputs() {
  const inputSearch = document.getElementById('input-search-produk');
  if (!inputSearch) return;

  inputSearch.addEventListener('input', () => {
    selectedResultIndex = -1;
    clearTimeout(searchDebounceTimer);
    const val = inputSearch.value.trim();
    searchDebounceTimer = setTimeout(() => {
      catalogLimit = catalogView === 'list' ? 150 : 120;
      renderProdukGrid(val);
    }, 120);
  });

  inputSearch.addEventListener('keydown', async (e) => {
    const query = inputSearch.value.trim();

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveResultSelection(1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveResultSelection(-1);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      clearTimeout(searchDebounceTimer);
      inputSearch.value = '';
      selectedResultIndex = -1;
      catalogLimit = catalogView === 'list' ? 150 : 120;
      renderProdukGrid();
      return;
    }
    if (e.key !== 'Enter' || !query) return;

    e.preventDefault();
    clearTimeout(searchDebounceTimer);

    const rows = currentResultRows();
    if (selectedResultIndex >= 0 && rows[selectedResultIndex]) {
      const produk = produkList.find(p => p.id === rows[selectedResultIndex].dataset.produkId);
      if (produk) {
        if (kasirMode === 'check') {
          priceCheckProduk = produk;
          renderPriceCheckCard();
          inputSearch.value = '';
          inputSearch.focus();
        } else {
          tambahKeKeranjangDanRefocus(produk);
        }
        return;
      }
    }

    await handleBarcodeOrSearchEnter(query);
  });

  // Navigasi keyboard di Daftar Item Pesanan (fokus lewat F1)
  const cartScroll = document.getElementById('keranjang-content');
  if (cartScroll) {
    cartScroll.addEventListener('keydown', (e) => {
      if (isAnyModalOpen()) return;
      if (keranjang.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = activeCartIndex < 0 ? 0 : (activeCartIndex + 1) % keranjang.length;
        setActiveCartRow(next);
        document.querySelector(`[data-cart-row="${next}"]`)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const next = activeCartIndex < 0 ? keranjang.length - 1 : (activeCartIndex - 1 + keranjang.length) % keranjang.length;
        setActiveCartRow(next);
        document.querySelector(`[data-cart-row="${next}"]`)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const idx = getTargetCartIndex();
        if (idx >= 0) openEditItem(idx);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const idx = getTargetCartIndex();
        if (idx >= 0) {
          hapusItem(idx);
          if (keranjang.length > 0) {
            setActiveCartRow(Math.min(idx, keranjang.length - 1));
            cartScroll.focus();
          } else {
            focusElement('#input-search-produk');
          }
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        focusElement('#input-search-produk');
      }
    });
  }

  // Navigasi keyboard di Daftar Produk (fokus lewat F2 atau Ctrl+A di luar input)
  const produkPanel = document.getElementById('produk-panel');
  if (produkPanel) {
    produkPanel.addEventListener('keydown', (e) => {
      if (isAnyModalOpen()) return;
      const rows = currentResultRows();
      if (rows.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveResultSelection(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveResultSelection(-1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const idx = selectedResultIndex >= 0 ? selectedResultIndex : 0;
        const target = rows[idx];
        const produk = target ? produkList.find(p => p.id === target.dataset.produkId) : null;
        if (!produk) return;
        if (kasirMode === 'check') {
          priceCheckProduk = produk;
          renderPriceCheckCard();
        } else {
          tambahKeKeranjangDanRefocus(produk);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        selectedResultIndex = -1;
        rows.forEach(r => r.classList.remove('produk-row-active'));
        focusElement('#input-search-produk');
      }
    });
  }
}

function focusCartItems() {
  if (keranjang.length === 0) {
    showToast('Keranjang masih kosong', 'info');
    return true;
  }
  const cartScroll = document.getElementById('keranjang-content');
  if (!cartScroll) return false;
  if (activeCartIndex < 0 || activeCartIndex >= keranjang.length) {
    activeCartIndex = 0;
  }
  setActiveCartRow(activeCartIndex);
  cartScroll.focus();
  document.querySelector(`[data-cart-row="${activeCartIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  return true;
}

function focusProductList() {
  const produkPanel = document.getElementById('produk-panel');
  const rows = currentResultRows();
  if (!produkPanel || rows.length === 0) {
    showToast('Tidak ada produk di katalog', 'info');
    return true;
  }
  if (selectedResultIndex < 0 || selectedResultIndex >= rows.length) {
    selectedResultIndex = 0;
  }
  rows.forEach((r, i) => r.classList.toggle('produk-row-active', i === selectedResultIndex));
  produkPanel.focus();
  rows[selectedResultIndex]?.scrollIntoView({ block: 'nearest' });
  return true;
}

function clearDeliveryForm() {
  deliveryForm = createEmptyDeliveryForm();
  syncHeaderCustomerUI();
  hitungTotal();
}

function syncHeaderCustomerUI() {
  const btnCustomer = document.getElementById('btn-olsera-customer');
  const titleSlot = document.getElementById('kasir-order-title-slot');
  const btnOngkir = document.getElementById('btn-action-ongkir');
  const btnDiskon = document.getElementById('btn-action-diskon');

  const active = hasAnyCustomerDraft();
  const dlvActive = isDeliveryActive();

  if (btnCustomer) {
    btnCustomer.classList.toggle('is-active', active);
  }
  if (btnOngkir) {
    btnOngkir.classList.toggle('is-highlighted', dlvActive || Number(deliveryForm.ongkir || 0) > 0);
  }
  if (btnDiskon) {
    btnDiskon.classList.toggle('is-highlighted', diskonNota > 0);
  }

  const kasirEl = document.getElementById('label-dilayani-oleh');
  if (kasirEl) kasirEl.textContent = shiftAktif?.kasir || '-';

  const dlvStrip = document.getElementById('kasir-delivery-strip');
  if (dlvStrip) {
    if (dlvActive) {
      const addrText = String(deliveryForm.alamat || '').trim() || 'Alamat belum diisi';
      const kurirText = String(deliveryForm.kurir || 'Kurir Lokal').trim();
      dlvStrip.style.display = '';
      dlvStrip.innerHTML = `<span class="kds-addr" title="${escapeHtml(addrText)}">${escapeHtml(addrText)}</span><span class="kds-kurir">${escapeHtml(kurirText)}</span>`;
    } else {
      dlvStrip.style.display = 'none';
      dlvStrip.innerHTML = '';
    }
  }

  if (!titleSlot) return;

  if (!active) {
    titleSlot.innerHTML = `<span class="kasir-olsera-title-plain">Pesanan Baru</span>`;
    return;
  }

  const namaLabel = String(deliveryForm.nama || '').trim() || 'Pelanggan Delivery';
  const kurirLabel = String(deliveryForm.kurir || '').trim();
  const ongkirVal = Number(deliveryForm.ongkir || 0);
  const infoText = kurirLabel ? `${namaLabel} · ${kurirLabel}` : namaLabel;

  titleSlot.innerHTML = `
    <div class="kasir-olsera-customer-pill-wrap">
      <button
        type="button"
        class="kasir-olsera-customer-summary"
        data-action="open-customer"
        title="${escapeHtml(deliveryForm.alamat || namaLabel)}">
        <span class="kocs-name">${escapeHtml(infoText)}</span>
        ${ongkirVal > 0 ? `<span class="kocs-ongkir num">Ongkir ${escapeHtml(formatRupiah(ongkirVal))}</span>` : ''}
      </button>
      <button
        type="button"
        class="kasir-olsera-customer-clear"
        data-action="clear-delivery"
        title="Lepas pelanggan (kembali ke pesanan biasa)"
        aria-label="Lepas pelanggan">&times;</button>
    </div>
  `;
}

function openDeliveryModal({ onAfterApply, focusField = 'search' } = {}) {
  openCustomerDeliveryModal(deliveryForm, {
    focusField,
    onApply: (data) => {
      deliveryForm = {
        customerId: data.customerId || null,
        nama: data.nama || '',
        telepon: data.telepon || '',
        alamat: data.alamat || '',
        kurir: data.kurir || 'Kurir Lokal',
        resi: data.resi ?? deliveryForm.resi ?? '',
        catatan: data.catatan || '',
        ongkir: Number(data.ongkir || 0)
      };
      syncHeaderCustomerUI();
      hitungTotal();
      clearInlineError();
      if (typeof onAfterApply === 'function') {
        onAfterApply(deliveryForm);
      }
    },
    onClear: () => {
      clearDeliveryForm();
    },
    onClose: () => {
      if (!isAnyModalOpen()) {
        focusElement('#input-search-produk');
      }
    }
  });
}

function openDiskonNotaModal() {
  document.getElementById(DISKON_MODAL_ID)?.remove();

  const subtotal = keranjang.reduce((sum, it) => sum + it.subtotal, 0);
  const current = diskonNota > 0 ? diskonNota : 0;
  let diskonMode = 'rp'; // 'rp' | 'pct'

  const overlay = document.createElement('div');
  overlay.id = DISKON_MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'dm-title');

  overlay.innerHTML = `
    <div class="pos-modal pos-modal--diskon" data-modal-card>
      <div class="pos-modal-head">
        <div>
          <h2 id="dm-title" class="pos-modal-title">Diskon Pesanan</h2>
          <div class="pos-modal-subtitle">Potongan harga untuk seluruh nota (Rp atau %).</div>
        </div>
        <button type="button" class="pos-modal-close" data-dm-close aria-label="Tutup">&times;</button>
      </div>
      <div class="pos-modal-body" style="display:flex; flex-direction:column; gap:12px;">
        <div id="dm-error" class="inline-error" style="display:none;"></div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <label for="dm-diskon-input" id="dm-diskon-label" style="margin:0;">Diskon Nota (Rp)</label>
          <div class="dm-mode-toggle" role="group" aria-label="Satuan diskon">
            <button type="button" class="dm-mode-btn active" data-dm-mode="rp">Rp</button>
            <button type="button" class="dm-mode-btn" data-dm-mode="pct">%</button>
          </div>
        </div>
        <div class="iem-field">
          <input type="text" inputmode="numeric" id="dm-diskon-input" class="num iem-input" style="font-size:20px; padding:10px 12px;" value="${current.toLocaleString('id-ID')}">
        </div>
        <div class="dm-summary">
          <div class="dm-summary-row">
            <span>Subtotal Barang</span>
            <span class="num">${formatRupiah(subtotal)}</span>
          </div>
          <div class="dm-summary-row">
            <span>Potongan Rupiah</span>
            <span id="dm-preview-potongan" class="num" style="color:var(--warn-text); font-weight:700;">-${formatRupiah(current)}</span>
          </div>
          <div class="dm-summary-row dm-summary-row--total">
            <span>Estimasi Tagihan</span>
            <span id="dm-preview-total" class="num">${formatRupiah(hitungTotalTagihan(subtotal, current, getActiveOngkir()))}</span>
          </div>
        </div>
      </div>
      <div class="pos-modal-foot">
        <div class="pos-modal-foot-left">
          <button type="button" class="secondary btn-danger" data-dm-action="clear">Hapus Diskon</button>
        </div>
        <div class="pos-modal-foot-right">
          <button type="button" class="secondary" data-dm-close>Batal <span class="shortcut-hint">Esc</span></button>
          <button type="button" class="primary" data-dm-action="apply">Terapkan <span class="shortcut-hint shortcut-hint--invert">Enter</span></button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  const inputEl = overlay.querySelector('#dm-diskon-input');
  const labelEl = overlay.querySelector('#dm-diskon-label');
  const errEl = overlay.querySelector('#dm-error');
  const potEl = overlay.querySelector('#dm-preview-potongan');
  const previewEl = overlay.querySelector('#dm-preview-total');
  bindNumericInput(inputEl);

  const showErr = (msg) => {
    errEl.textContent = msg;
    errEl.style.display = 'block';
  };
  const clearErr = () => {
    errEl.textContent = '';
    errEl.style.display = 'none';
  };

  const computeEffectiveDiskon = (rawVal) => hitungDiskonNota({ subtotal, mode: diskonMode, value: rawVal });

  const refreshPreview = () => {
    const rawVal = readNumericInput(inputEl);
    const safeRaw = Number.isFinite(rawVal) && rawVal >= 0 ? rawVal : 0;
    const eff = computeEffectiveDiskon(safeRaw);
    if (potEl) potEl.textContent = `-${formatRupiah(eff)}`;
    if (previewEl) previewEl.textContent = formatRupiah(hitungTotalTagihan(subtotal, eff, getActiveOngkir()));
  };

  const close = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    if (!isAnyModalOpen()) focusElement('#input-search-produk');
  };

  const apply = (valOverride) => {
    if (valOverride === 0) {
      diskonNota = 0;
      syncHeaderCustomerUI();
      hitungTotal();
      close();
      return;
    }
    const val = readNumericInput(inputEl);
    if (!Number.isSafeInteger(val) || val < 0) {
      showErr('Nominal diskon harus bilangan bulat >= 0');
      inputEl.focus();
      inputEl.select();
      return;
    }
    if (diskonMode === 'pct' && val > 100) {
      showErr('Persentase diskon tidak boleh lebih dari 100%');
      inputEl.focus();
      inputEl.select();
      return;
    }
    if (diskonMode === 'rp' && subtotal > 0 && val > subtotal) {
      showErr('Diskon nota tidak boleh melebihi subtotal barang');
      inputEl.focus();
      inputEl.select();
      return;
    }
    diskonNota = computeEffectiveDiskon(val);
    syncHeaderCustomerUI();
    hitungTotal();
    close();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    } else if (e.key === 'Enter' && !e.altKey) {
      const btn = document.activeElement?.closest?.('button[data-dm-action], button[data-dm-close]');
      if (btn && btn.dataset.dmAction !== 'apply') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      apply();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  inputEl.addEventListener('input', () => {
    clearErr();
    refreshPreview();
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-dm-close]')) {
      close();
      return;
    }
    const modeBtn = e.target.closest('[data-dm-mode]');
    if (modeBtn) {
      diskonMode = modeBtn.dataset.dmMode === 'pct' ? 'pct' : 'rp';
      overlay.querySelectorAll('[data-dm-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.dmMode === diskonMode);
      });
      if (labelEl) labelEl.textContent = diskonMode === 'pct' ? 'Diskon Nota (%)' : 'Diskon Nota (Rp)';
      inputEl.value = '';
      clearErr();
      refreshPreview();
      inputEl.focus();
      return;
    }
    const btn = e.target.closest('[data-dm-action]');
    if (!btn) return;
    if (btn.dataset.dmAction === 'clear') apply(0);
    if (btn.dataset.dmAction === 'apply') apply();
  });

  setTimeout(() => {
    inputEl.focus();
    inputEl.select();
  }, 0);
}

function getActiveOngkir() {
  return Math.max(0, Number(deliveryForm.ongkir || 0));
}

function getDiskonNota() {
  return Number.isSafeInteger(diskonNota) && diskonNota >= 0 ? diskonNota : 0;
}

function hitungTotalNetto() {
  const subtotal = keranjang.reduce((sum, it) => sum + it.subtotal, 0);
  return hitungTotalTagihan(subtotal, getDiskonNota(), getActiveOngkir());
}

function hitungTotal() {
  const subtotal = keranjang.reduce((sum, it) => sum + it.subtotal, 0);
  const diskon = getDiskonNota();
  const ongkir = getActiveOngkir();
  const totalQty = keranjang.reduce((sum, it) => sum + it.qty, 0);
  const totalNetto = hitungTotalTagihan(subtotal, diskon, ongkir);

  const qtyEl = document.getElementById('label-jumlah-item');
  if (qtyEl) qtyEl.textContent = String(totalQty);

  const diskonRow = document.getElementById('row-summary-diskon');
  const diskonLabel = document.getElementById('label-summary-diskon');
  if (diskonRow && diskonLabel) {
    if (diskon > 0) {
      diskonRow.style.display = 'flex';
      diskonLabel.textContent = `-${formatRupiah(diskon)}`;
    } else {
      diskonRow.style.display = 'none';
    }
  }

  const ongkirRow = document.getElementById('row-summary-ongkir');
  const ongkirLabel = document.getElementById('label-summary-ongkir');
  if (ongkirRow && ongkirLabel) {
    if (ongkir > 0) {
      ongkirRow.style.display = 'flex';
      ongkirLabel.textContent = formatRupiah(ongkir);
    } else {
      ongkirRow.style.display = 'none';
    }
  }

  const totalEl = document.getElementById('label-total');
  if (totalEl) totalEl.textContent = formatRupiah(totalNetto);
}

async function previewDraftInvoice() {
  if (keranjang.length === 0) {
    showInlineError('Keranjang kosong — tambahkan produk terlebih dahulu');
    focusElement('#input-search-produk');
    return;
  }
  clearInlineError();

  const hasCustomer = hasAnyCustomerDraft();
  const draft = {
    items: keranjang.map(it => ({ ...it })),
    diskonNota: getDiskonNota(),
    ongkir: getActiveOngkir(),
    delivery: hasCustomer
      ? {
          customerId: deliveryForm.customerId || null,
          nama: String(deliveryForm.nama || '').trim() || 'Pelanggan',
          telepon: String(deliveryForm.telepon || '').trim(),
          alamat: String(deliveryForm.alamat || '').trim(),
          kurir: String(deliveryForm.kurir || 'Kurir Lokal').trim(),
          catatan: String(deliveryForm.catatan || '').trim(),
          statusKirim: 'menunggu_bayar'
        }
      : null,
    kasir: shiftAktif?.kasir || ''
  };

  await showInvoiceModal(draft);
}

function openCheckout() {
  if (keranjang.length === 0) {
    showInlineError('Keranjang kosong — tambahkan produk terlebih dahulu');
    focusElement('#input-search-produk');
    return;
  }
  clearInlineError();

  openCheckoutModal({
    keranjang,
    orderMode: getOrderMode(),
    deliveryForm: { ...deliveryForm },
    diskonNota: getDiskonNota(),
    shiftAktif,
    metodeAktif: metodeBayarAktif,
    editingPendingOrder: editingPendingOrder ? { ...editingPendingOrder } : null,
    onDeliveryUpdated: (updated) => {
      if (updated && typeof updated === 'object') {
        deliveryForm = {
          customerId: updated.customerId || null,
          nama: updated.nama || '',
          telepon: updated.telepon || '',
          alamat: updated.alamat || '',
          kurir: updated.kurir || 'Kurir Lokal',
          resi: updated.resi ?? deliveryForm.resi ?? '',
          catatan: updated.catatan || '',
          ongkir: Number(updated.ongkir || 0)
        };
        syncHeaderCustomerUI();
        hitungTotal();
      }
    },
    onEditDelivery: ({ diskonNota: nextDiskon, ongkir }) => {
      if (Number.isSafeInteger(nextDiskon) && nextDiskon >= 0) {
        diskonNota = nextDiskon;
      }
      if (Number.isSafeInteger(ongkir) && ongkir >= 0) {
        deliveryForm.ongkir = ongkir;
      }
      syncHeaderCustomerUI();
      hitungTotal();
      openDeliveryModal({
        onAfterApply: () => openCheckout()
      });
    },
    onComplete: async (savedSale) => {
      lastSaleId = savedSale?.id || null;
      editingPendingOrder = null;
      syncEditBannerUI();
      produkList = await listProduk({ aktif: true });
      resetKeranjang({ focusSearch: false });
      const afterSale = document.getElementById('after-sale-actions');
      if (afterSale && lastSaleId) afterSale.style.display = 'block';
      await refreshDeliveryBadge();
    },
    onPendingSaved: async () => {
      resetKeranjang({ focusSearch: false });
      await refreshDeliveryBadge();
    },
    onClose: () => {
      if (!isAnyModalOpen()) {
        focusElement('#input-search-produk');
      }
    }
  });
}

async function bayarTunaiUangPasInstan() {
  if (quickActionBusy) return;
  if (keranjang.length === 0) {
    showInlineError('Keranjang kosong — tambahkan produk terlebih dahulu');
    focusElement('#input-search-produk');
    return;
  }
  const total = hitungTotalNetto();
  if (total <= 0) {
    showInlineError('Total tagihan harus lebih dari Rp 0');
    return;
  }

  quickActionBusy = true;
  setQuickButtonsDisabled(true);
  clearInlineError();
  try {
    let savedSale;
    const pembayaran = [{ metode: 'tunai', jumlah: total }];
    if (editingPendingOrder?.id) {
      await updatePendingDelivery(editingPendingOrder.id, {
        items: keranjang.map(it => ({ ...it })),
        diskonNota: getDiskonNota(),
        ongkir: Number(deliveryForm.ongkir || 0),
        delivery: {
          customerId: deliveryForm.customerId || null,
          nama: deliveryForm.nama.trim(),
          telepon: String(deliveryForm.telepon || '').trim(),
          alamat: deliveryForm.alamat.trim(),
          kurir: String(deliveryForm.kurir || 'Kurir Lokal').trim() || 'Kurir Lokal',
          resi: String(deliveryForm.resi || '').trim(),
          catatan: String(deliveryForm.catatan || '').trim(),
          statusKirim: 'menunggu_bayar'
        },
        kasir: shiftAktif?.kasir || ''
      });
      const { sale } = await lunasiPendingDelivery(editingPendingOrder.id, {
        shiftId: shiftAktif.id,
        pembayaran,
        kasir: shiftAktif.kasir
      });
      savedSale = sale;
      editingPendingOrder = null;
      syncEditBannerUI();
    } else {
      savedSale = await simpanPenjualan({
        shiftId: shiftAktif.id,
        items: keranjang,
        diskonNota: getDiskonNota(),
        ongkir: 0,
        tipeOrder: 'walkin',
        customerId: deliveryForm.customerId || null,
        delivery: null,
        pembayaran,
        kasir: shiftAktif.kasir
      });
    }

    lastSaleId = savedSale?.id || null;
    produkList = await listProduk({ aktif: true });

    resetKeranjang({ focusSearch: false });
    const afterSale = document.getElementById('after-sale-actions');
    if (afterSale && lastSaleId) afterSale.style.display = 'block';
    await refreshDeliveryBadge();
    await openTransactionDoneModal(savedSale, {
      onClose: () => focusElement('#input-search-produk')
    });
  } catch (err) {
    showInlineError('Gagal simpan: ' + err.message);
  } finally {
    quickActionBusy = false;
    setQuickButtonsDisabled(false);
  }
}

async function saveEditedPendingDelivery() {
  if (quickActionBusy || !editingPendingOrder) return;
  if (keranjang.length === 0) {
    showInlineError('Keranjang kosong — tambahkan produk terlebih dahulu');
    focusElement('#input-search-produk');
    return;
  }

  const check = validateDeliveryInput({
    nama: deliveryForm.nama,
    alamat: deliveryForm.alamat,
    ongkir: Number(deliveryForm.ongkir || 0)
  });

  if (!check.ok) {
    openDeliveryModal({
      onAfterApply: () => {
        saveEditedPendingDelivery();
      }
    });
    return;
  }

  quickActionBusy = true;
  setQuickButtonsDisabled(true);
  clearInlineError();
  try {
    const targetId = editingPendingOrder.id;
    const updatedOrder = await updatePendingDelivery(targetId, {
      items: keranjang.map(it => ({ ...it })),
      diskonNota: getDiskonNota(),
      ongkir: Number(deliveryForm.ongkir || 0),
      delivery: {
        customerId: deliveryForm.customerId || null,
        nama: deliveryForm.nama.trim(),
        telepon: String(deliveryForm.telepon || '').trim(),
        alamat: deliveryForm.alamat.trim(),
        kurir: String(deliveryForm.kurir || 'Kurir Lokal').trim() || 'Kurir Lokal',
        resi: String(deliveryForm.resi || '').trim(),
        catatan: String(deliveryForm.catatan || '').trim(),
        statusKirim: 'menunggu_bayar'
      },
      kasir: shiftAktif?.kasir || ''
    });

    editingPendingOrder = null;
    resetKeranjang({ focusSearch: false });
    await refreshDeliveryBadge();
    showToast(`Revisi order ${updatedOrder?.noOrder || ''} disimpan`, 'success');
    await showInvoiceModal(updatedOrder);
  } catch (err) {
    showInlineError('Gagal menyimpan revisi: ' + err.message);
  } finally {
    quickActionBusy = false;
    setQuickButtonsDisabled(false);
  }
}

function cancelEditPendingDelivery() {
  if (!editingPendingOrder) return;
  const noOrder = editingPendingOrder.noOrder;
  editingPendingOrder = null;
  resetKeranjang({ focusSearch: true });
  showToast(`Edit ${noOrder} dibatalkan`, 'info');
}

async function activateKasirTabAndSync() {
  document.querySelectorAll('.tab-btn').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === 'kasir');
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.dataset.panel === 'kasir');
  });
  const titleEl = document.getElementById('context-page-title');
  if (titleEl) titleEl.textContent = 'Kasir';

  await initKasirUI();
  clearInlineError();
  focusElement('#input-search-produk');
}

async function editPendingDeliveryOrder(orderId) {
  const shiftTerbaru = await getShiftTerbuka();
  shiftAktif = shiftTerbaru;
  if (!shiftTerbaru) {
    showToast('Buka shift terlebih dahulu sebelum mengedit order', 'warn');
    return false;
  }

  if (editingPendingOrder && editingPendingOrder.id === orderId) {
    await activateKasirTabAndSync();
    showToast('Order ini sedang diedit', 'info');
    return true;
  }

  const order = await getPendingDelivery(orderId);
  if (!order || order.statusBayar !== 'belum_bayar' || order.batal) {
    showToast('Order pending tidak ditemukan atau sudah tidak bisa diedit', 'warn');
    return false;
  }

  let prevHeld = null;
  let canceledPrevNoOrder = null;
  if (editingPendingOrder && editingPendingOrder.id !== orderId) {
    canceledPrevNoOrder = editingPendingOrder.noOrder;
    editingPendingOrder = null;
  } else if (keranjang.length > 0) {
    try {
      prevHeld = await saveHeldOrder({
        items: keranjang,
        diskonNota: getDiskonNota(),
        deliveryForm: hasAnyCustomerDraft() ? { ...deliveryForm } : null,
        kasir: shiftAktif?.kasir || ''
      });
    } catch (err) {
      showToast('Gagal memarkir pesanan saat ini: ' + err.message, 'error');
      return false;
    }
  }

  if (!produkList.length) {
    produkList = await listProduk({ aktif: true });
  }

  keranjang = Array.isArray(order.items) ? order.items.map(it => {
    const mapped = { ...it };
    if (mapped.hargaManual === undefined) {
      const produk = produkList.find(p => p.id === mapped.produkId);
      if (produk) {
        const resolved = resolveHargaProduk(produk, mapped.qty);
        if (Number(mapped.hargaJualSnapshot) !== resolved.harga) {
          mapped.hargaManual = true;
        }
      }
    }
    return mapped;
  }) : [];
  diskonNota = Math.max(0, Math.round(Number(order.diskonNota) || 0));
  const dlv = order.delivery || {};
  deliveryForm = {
    ...createEmptyDeliveryForm(),
    customerId: dlv.customerId || null,
    nama: dlv.nama || '',
    telepon: dlv.telepon || '',
    alamat: dlv.alamat || '',
    kurir: dlv.kurir || 'Kurir Lokal',
    resi: dlv.resi || '',
    catatan: dlv.catatan || '',
    ongkir: Number(order.ongkir || 0)
  };
  editingPendingOrder = { id: order.id, noOrder: order.noOrder || order.id };
  activeCartIndex = keranjang.length - 1;
  selectedResultIndex = -1;

  await activateKasirTabAndSync();

  if (canceledPrevNoOrder) {
    showToast(`Perubahan belum disimpan pada ${canceledPrevNoOrder} dibatalkan`, 'info');
  } else if (prevHeld) {
    showToast(`${prevHeld.label} otomatis diparkir — mengedit ${editingPendingOrder.noOrder}`, 'info');
  } else {
    showToast(`Mengedit ${editingPendingOrder.noOrder}`, 'info');
  }
  return true;
}

async function loadRepeatOrderToKasir(order) {
  const shiftTerbaru = await getShiftTerbuka();
  shiftAktif = shiftTerbaru;
  if (!shiftTerbaru) {
    showToast('Buka shift terlebih dahulu sebelum memuat ulang order', 'warn');
    return false;
  }

  if (!order || typeof order !== 'object') {
    showToast('Data order tidak valid', 'warn');
    return false;
  }

  let prevHeld = null;
  if (keranjang.length > 0) {
    try {
      prevHeld = await saveHeldOrder({
        items: keranjang,
        diskonNota: getDiskonNota(),
        deliveryForm: hasAnyCustomerDraft() ? { ...deliveryForm } : null,
        kasir: shiftAktif?.kasir || ''
      });
    } catch (err) {
      showToast('Gagal memarkir pesanan saat ini: ' + err.message, 'error');
      return false;
    }
  }

  editingPendingOrder = null;
  produkList = await listProduk({ aktif: true });

  const rawItems = Array.isArray(order.items) ? order.items : [];
  const mappedItems = [];
  const skippedNames = [];

  for (const it of rawItems) {
    const produk = produkList.find(p => p.id === it.produkId);
    if (!produk) {
      skippedNames.push(it.nama || it.produkId || 'Produk');
      continue;
    }
    const qty = Math.max(1, Math.floor(Number(it.qty) || 1));
    const res = resolveHargaProduk(produk, qty);
    mappedItems.push({
      produkId: produk.id,
      nama: produk.nama,
      qty,
      hargaJualSnapshot: res.harga,
      hppSnapshot: produk.hpp,
      diskonItem: 0,
      subtotal: Math.max(0, qty * res.harga),
      isGrosir: res.isGrosir,
      hargaNormal: res.hargaNormal,
      hargaManual: false
    });
  }

  keranjang = mappedItems;
  diskonNota = 0;
  const dlv = order.delivery || {};
  deliveryForm = {
    ...createEmptyDeliveryForm(),
    customerId: dlv.customerId || null,
    nama: dlv.nama || '',
    telepon: dlv.telepon || '',
    alamat: dlv.alamat || '',
    kurir: dlv.kurir || 'Kurir Lokal',
    resi: dlv.resi || '',
    catatan: dlv.catatan || '',
    ongkir: Number(order.ongkir || 0)
  };
  activeCartIndex = keranjang.length - 1;
  selectedResultIndex = -1;

  await activateKasirTabAndSync();

  if (skippedNames.length > 0) {
    showToast(`${skippedNames.length} produk tidak aktif dilewati: ${skippedNames.join(', ')}`, 'warn', 4500);
  }
  if (prevHeld) {
    showToast(`${prevHeld.label} otomatis diparkir — ${mappedItems.length} item dimuat ulang`, 'info');
  } else if (mappedItems.length > 0) {
    showToast(`${mappedItems.length} item berhasil dimuat ke kasir`, 'success');
  } else {
    showToast('Data pelanggan dimuat, namun tidak ada item aktif yang tersisa', 'warn');
  }
  return true;
}

async function simpanPendingDeliveryCepat() {
  if (editingPendingOrder) {
    await saveEditedPendingDelivery();
    return;
  }
  if (quickActionBusy) return;
  if (keranjang.length === 0) {
    showInlineError('Keranjang kosong — tambahkan produk terlebih dahulu');
    focusElement('#input-search-produk');
    return;
  }

  const check = validateDeliveryInput({
    nama: deliveryForm.nama,
    alamat: deliveryForm.alamat,
    ongkir: Number(deliveryForm.ongkir || 0)
  });

  if (!check.ok) {
    openDeliveryModal({
      onAfterApply: () => {
        simpanPendingDeliveryCepat();
      }
    });
    return;
  }

  quickActionBusy = true;
  setQuickButtonsDisabled(true);
  clearInlineError();
  try {
    const order = await buatPendingDelivery({
      items: keranjang.map(it => ({ ...it })),
      diskonNota: getDiskonNota(),
      ongkir: Number(deliveryForm.ongkir || 0),
      delivery: {
        customerId: deliveryForm.customerId || null,
        nama: deliveryForm.nama.trim(),
        telepon: String(deliveryForm.telepon || '').trim(),
        alamat: deliveryForm.alamat.trim(),
        kurir: String(deliveryForm.kurir || 'Kurir Lokal').trim() || 'Kurir Lokal',
        resi: String(deliveryForm.resi || '').trim(),
        catatan: String(deliveryForm.catatan || '').trim(),
        statusKirim: 'menunggu_bayar'
      },
      kasir: shiftAktif.kasir
    });

    resetKeranjang({ focusSearch: false });
    await refreshDeliveryBadge();
    showToast(`Delivery order ${order?.noOrder || ''} disimpan pending`, 'success');
    await showInvoiceModal(order);
  } catch (err) {
    showInlineError('Gagal simpan pending: ' + err.message);
  } finally {
    quickActionBusy = false;
    setQuickButtonsDisabled(false);
  }
}

function setQuickButtonsDisabled(flag) {
  const btnCheckout = document.getElementById('btn-checkout');
  if (btnCheckout) btnCheckout.disabled = flag;
}

function syncHoldUI(heldCount = 0) {
  const holdBadge = document.getElementById('badge-held-orders');
  if (holdBadge) {
    if (heldCount > 0) {
      holdBadge.textContent = String(heldCount);
      holdBadge.style.display = 'inline-flex';
    } else {
      holdBadge.textContent = '0';
      holdBadge.style.display = 'none';
    }
  }

  const heldBar = document.getElementById('kasir-held-bar');
  const heldText = document.getElementById('kasir-held-bar-text');
  if (heldBar && heldText) {
    if (heldCount > 0) {
      heldText.textContent = `${heldCount} pesanan diparkir`;
      heldBar.style.display = 'flex';
    } else {
      heldBar.style.display = 'none';
    }
  }
}

async function handleHoldOrList() {
  if (keranjang.length === 0) {
    openHoldList();
    return;
  }

  try {
    const held = await saveHeldOrder({
      items: keranjang,
      diskonNota: getDiskonNota(),
      deliveryForm: hasAnyCustomerDraft() ? { ...deliveryForm } : null,
      kasir: shiftAktif?.kasir || ''
    });
    resetKeranjang();
    await refreshDeliveryBadge();
    showToast(`${held.label} diparkir (${held.totalQty} item) — siap layani pembeli berikutnya`, 'success');
  } catch (err) {
    showToast('Gagal memarkir pesanan: ' + err.message, 'error');
  }
}

function openHoldList() {
  openHoldOrdersModal({
    onResume: (order) => {
      resumeHeldOrder(order.id);
    },
    onChanged: () => {
      refreshDeliveryBadge();
    }
  });
}

async function resumeHeldOrder(orderId) {
  const shiftTerbaru = await getShiftTerbuka();
  shiftAktif = shiftTerbaru;
  if (!shiftTerbaru) {
    showToast('Buka shift terlebih dahulu sebelum melanjutkan pesanan', 'warn');
    return false;
  }

  let heldList = [];
  try {
    heldList = await listHeldOrders();
  } catch (err) {
    showToast('Gagal memuat pesanan diparkir: ' + err.message, 'error');
    return false;
  }
  const candidate = heldList.find(o => o.id === orderId);
  if (!candidate) {
    showToast('Pesanan diparkir tidak ditemukan', 'warn');
    await refreshDeliveryBadge();
    return false;
  }

  let prevHeld = null;
  if (keranjang.length > 0) {
    try {
      prevHeld = await saveHeldOrder({
        items: keranjang,
        diskonNota: getDiskonNota(),
        deliveryForm: hasAnyCustomerDraft() ? { ...deliveryForm } : null,
        kasir: shiftAktif?.kasir || ''
      });
    } catch (err) {
      showToast('Gagal memarkir pesanan aktif: ' + err.message, 'error');
      return false;
    }
  }

  const order = await takeHeldOrder(orderId);
  if (!order) {
    showToast('Pesanan diparkir gagal dimuat', 'warn');
    await refreshDeliveryBadge();
    return false;
  }

  keranjang = Array.isArray(order.items) ? order.items.map(it => ({ ...it })) : [];
  diskonNota = Math.max(0, Math.round(Number(order.diskonNota) || 0));
  deliveryForm = order.deliveryForm && typeof order.deliveryForm === 'object'
    ? { ...createEmptyDeliveryForm(), ...order.deliveryForm }
    : createEmptyDeliveryForm();
  editingPendingOrder = null;
  activeCartIndex = keranjang.length - 1;
  selectedResultIndex = -1;

  if (!document.getElementById('kasir-root')) {
    await initKasirUI();
  } else {
    syncHeaderCustomerUI();
    syncEditBannerUI();
    clearInlineError();
    renderKeranjang();
    await refreshDeliveryBadge();
    focusElement('#input-search-produk');
  }

  if (prevHeld) {
    showToast(`${prevHeld.label} otomatis diparkir — melanjutkan ${order.label}`, 'info');
  } else {
    showToast(`Melanjutkan ${order.label}`, 'success');
  }
  return true;
}

async function refreshDeliveryBadge() {
  let heldCount = 0;
  try {
    heldCount = await countHeldOrders();
  } catch (err) {
    console.warn('Gagal memuat counter hold order:', err);
  }
  syncHoldUI(heldCount);

  const badge = document.getElementById('badge-pending-delivery');
  if (!badge) return;
  const actionBtn = badge.closest('.kasir-circle-action');
  try {
    const pendingCount = await countPendingDelivery();
    const totalCount = pendingCount + heldCount;
    if (totalCount > 0) {
      badge.textContent = String(totalCount);
      badge.style.display = 'inline-flex';
      actionBtn?.classList.add('is-highlighted');
    } else {
      badge.textContent = '0';
      badge.style.display = 'none';
      actionBtn?.classList.remove('is-highlighted');
    }
  } catch (err) {
    console.warn('Gagal memuat counter delivery:', err);
    if (heldCount > 0) {
      badge.textContent = String(heldCount);
      badge.style.display = 'inline-flex';
      actionBtn?.classList.add('is-highlighted');
    } else {
      badge.textContent = '0';
      badge.style.display = 'none';
      actionBtn?.classList.remove('is-highlighted');
    }
  }
}

function currentResultRows() {
  return Array.from(document.querySelectorAll('#produk-grid [data-action="produk-row"]'));
}

function syncCatalogViewUI() {
  const isList = catalogView === 'list';
  const btnGrid = document.getElementById('btn-view-grid');
  const btnList = document.getElementById('btn-view-list');
  const grid = document.getElementById('produk-grid');
  if (btnGrid) {
    btnGrid.classList.toggle('active', !isList);
    btnGrid.setAttribute('aria-pressed', String(!isList));
  }
  if (btnList) {
    btnList.classList.toggle('active', isList);
    btnList.setAttribute('aria-pressed', String(isList));
  }
  if (grid) {
    grid.className = isList ? 'produk-list-wrap' : 'produk-grid produk-grid--olsera';
  }
}

function getCartQtyMap() {
  const map = new Map();
  for (const it of keranjang) {
    if (!it?.produkId) continue;
    map.set(it.produkId, (map.get(it.produkId) || 0) + (Number(it.qty) || 0));
  }
  return map;
}

function syncCatalogCartBadges() {
  const qtyMap = getCartQtyMap();
  document.querySelectorAll('[data-qty-badge]').forEach((el) => {
    const qty = qtyMap.get(el.dataset.qtyBadge) || 0;
    if (qty > 0) {
      el.textContent = String(qty);
      el.style.display = '';
    } else {
      el.textContent = '';
      el.style.display = 'none';
    }
  });
}

function setCatalogView(view) {
  catalogView = view === 'list' ? 'list' : 'grid';
  catalogLimit = catalogView === 'list' ? 150 : 120;
  saveCatalogViewPref(catalogView);
  selectedResultIndex = -1;
  syncCatalogViewUI();
  const q = document.getElementById('input-search-produk')?.value.trim() || '';
  renderProdukGrid(q);
}

function renderCatalogFooter(shownCount, totalCount) {
  const countEl = document.getElementById('kasir-catalog-count');
  const footer = document.getElementById('kasir-catalog-footer');
  const catSuffix = selectedKategori !== 'Semua' ? ` (${selectedKategori})` : '';

  if (countEl) {
    countEl.textContent = totalCount === 0
      ? `0 produk${catSuffix}`
      : `Menampilkan ${shownCount} dari ${totalCount} produk${catSuffix}`;
  }

  if (!footer) return;
  const hasMore = totalCount > 0 && shownCount < totalCount;
  if (!hasMore) {
    footer.style.display = 'none';
    footer.innerHTML = '';
    return;
  }
  footer.style.display = 'flex';
  footer.innerHTML = `
    <span class="num">Masih ada <strong>${totalCount - shownCount}</strong> produk lainnya${selectedKategori !== 'Semua' ? ` di ${escapeHtml(selectedKategori)}` : ''}</span>
    <button type="button" class="secondary btn-sm" data-action="load-more-catalog">Muat Lebih Banyak (+${Math.min(catalogView === 'list' ? 150 : 120, totalCount - shownCount)})</button>
  `;
}

function renderProdukGrid(searchQuery = '') {
  const grid = document.getElementById('produk-grid');
  if (!grid) return;

  grid.className = catalogView === 'list' ? 'produk-list-wrap' : 'produk-grid produk-grid--olsera';

  const filtered = filterAndSortProducts(produkList, {
    query: searchQuery,
    kategori: selectedKategori,
    hideZeroStock,
    sortMode: catalogSortMode,
    salesCountMap: topProductCounts
  });

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="text-gray text-center" style="grid-column:1/-1; padding:2.5rem;">Tidak ada produk yang cocok</div>';
    renderCatalogFooter(0, 0);
    return;
  }

  const shownItems = filtered.slice(0, catalogLimit);
  const cartQtyMap = getCartQtyMap();

  if (catalogView === 'list') {
    const rowsHtml = shownItems.map(p => {
      const stokVal = Number(p.stok || 0);
      const stokCls = stokVal <= 0 ? 'olsera-stok--empty' : stokVal <= (p.stokMin || 5) ? 'olsera-stok--low' : '';
      const emptyCls = stokVal <= 0 ? ' olsera-prod-card--empty' : '';
      const katText = (p.kategori || '').trim();
      const hasGrosir = Array.isArray(p.hargaGrosir) && p.hargaGrosir.length > 0;
      const inCartQty = cartQtyMap.get(p.id) || 0;
      return `
        <tr data-action="produk-row" data-produk-id="${escapeHtml(p.id)}" class="produk-list-row${emptyCls}">
          <td class="produk-list-name">
            <div>
              ${escapeHtml(p.nama)}
              ${hasGrosir ? '<span class="olsera-prod-grosir-dot">Grosir</span>' : ''}
              <span class="olsera-prod-qty-badge" data-qty-badge="${escapeHtml(p.id)}"${inCartQty > 0 ? '' : ' style="display:none;"'}>${inCartQty > 0 ? inCartQty : ''}</span>
            </div>
            ${p.barcode ? `<span class="produk-card-code">${escapeHtml(p.barcode)}</span>` : ''}
          </td>
          <td class="produk-list-cat">${katText ? escapeHtml(katText) : '<span class="text-gray">-</span>'}</td>
          <td class="text-center num"><span class="olsera-stok-num ${stokCls}">${stokVal}</span></td>
          <td class="num text-right produk-list-price">${formatRupiah(p.hargaJual)}</td>
        </tr>
      `;
    }).join('');

    grid.innerHTML = `
      <table class="produk-list-table">
        <thead>
          <tr>
            <th>Nama Produk</th>
            <th style="width:140px;">Kategori</th>
            <th style="text-align:center; width:74px;">Stok</th>
            <th style="text-align:right; width:115px;">Harga</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;
    renderCatalogFooter(shownItems.length, filtered.length);
    return;
  }

  grid.innerHTML = shownItems.map(p => {
    const stokVal = Number(p.stok || 0);
    const stokCls = stokVal <= 0 ? 'olsera-stok--empty' : stokVal <= (p.stokMin || 5) ? 'olsera-stok--low' : '';
    const emptyCls = stokVal <= 0 ? ' olsera-prod-card--empty' : '';
    const hasGrosir = Array.isArray(p.hargaGrosir) && p.hargaGrosir.length > 0;
    const inCartQty = cartQtyMap.get(p.id) || 0;
    return `
      <div data-action="produk-row" data-produk-id="${escapeHtml(p.id)}" class="produk-card produk-card--olsera${emptyCls}" title="${escapeHtml(p.nama)}">
        <span class="olsera-prod-qty-badge" data-qty-badge="${escapeHtml(p.id)}"${inCartQty > 0 ? '' : ' style="display:none;"'}>${inCartQty > 0 ? inCartQty : ''}</span>
        <div class="produk-card-olsera-name">${escapeHtml(p.nama)}</div>
        <div class="produk-card-olsera-foot">
          <span class="olsera-stok-num num ${stokCls}">${stokVal}</span>
          ${hasGrosir ? '<span class="olsera-prod-grosir-dot">Grosir</span>' : ''}
          <span class="olsera-price-num num">${formatHargaRingkas(p.hargaJual)}</span>
        </div>
      </div>
    `;
  }).join('');
  renderCatalogFooter(shownItems.length, filtered.length);
}

function moveResultSelection(delta) {
  const rows = currentResultRows();
  if (rows.length === 0) return;
  selectedResultIndex = (selectedResultIndex + delta + rows.length) % rows.length;
  rows.forEach((r, i) => r.classList.toggle('produk-row-active', i === selectedResultIndex));
  rows[selectedResultIndex].scrollIntoView({ block: 'nearest' });
}

function tambahKeKeranjangDanRefocus(produk) {
  tambahKeKeranjang(produk);
  const inputSearch = document.getElementById('input-search-produk');
  if (inputSearch) {
    const hadQuery = Boolean(inputSearch.value.trim());
    inputSearch.value = '';
    selectedResultIndex = -1;
    // Optimasi DOM: jika tidak sedang memfilter, cukup update badge tanpa rebuild grid penuh
    if (hadQuery) {
      renderProdukGrid();
    } else {
      syncCatalogCartBadges();
    }
    inputSearch.focus();
  }
}

function applyWholesalePrice(cartItem, produk) {
  if (!cartItem || cartItem.hargaManual || !produk) return;
  const res = resolveHargaProduk(produk, cartItem.qty);
  cartItem.hargaJualSnapshot = res.harga;
  cartItem.isGrosir = res.isGrosir;
  cartItem.hargaNormal = res.hargaNormal;
}

function triggerCartFlash(produkId) {
  lastFlashedProdukId = produkId || null;
  if (flashClearTimer) clearTimeout(flashClearTimer);
  flashClearTimer = setTimeout(() => {
    lastFlashedProdukId = null;
    document.querySelectorAll('.cart-row--flash').forEach(el => el.classList.remove('cart-row--flash'));
  }, 450);
}

function recalcCartItem(item) {
  const gross = item.qty * item.hargaJualSnapshot;
  if (Number(item.diskonItem || 0) > gross) {
    item.diskonItem = gross;
  }
  item.subtotal = Math.max(0, gross - Number(item.diskonItem || 0));
}

function tambahKeKeranjang(produk) {
  const existing = keranjang.find(it => it.produkId === produk.id);
  if (existing) {
    existing.qty++;
    applyWholesalePrice(existing, produk);
    recalcCartItem(existing);
    activeCartIndex = keranjang.indexOf(existing);
  } else {
    if ((produk.stok || 0) <= 0) {
      showToast(`Stok sistem "${produk.nama}" 0 — pastikan barang fisik tersedia`, 'warn');
    }
    const newItem = {
      produkId: produk.id,
      nama: produk.nama,
      qty: 1,
      hargaJualSnapshot: produk.hargaJual,
      hppSnapshot: produk.hpp,
      diskonItem: 0,
      subtotal: produk.hargaJual,
      hargaManual: false
    };
    applyWholesalePrice(newItem, produk);
    recalcCartItem(newItem);
    keranjang.push(newItem);
    activeCartIndex = keranjang.length - 1;
  }
  triggerCartFlash(produk.id);
  clearInlineError();
  renderKeranjang();
}

function ubahQty(index, delta) {
  const it = keranjang[index];
  if (!it) return;
  it.qty += delta;
  if (it.qty <= 0) {
    keranjang.splice(index, 1);
  } else {
    const produk = produkList.find(p => p.id === it.produkId);
    applyWholesalePrice(it, produk);
    recalcCartItem(it);
    triggerCartFlash(it.produkId);
  }
  renderKeranjang();
}

function hapusItem(index) {
  if (!keranjang[index]) return;
  keranjang.splice(index, 1);
  if (activeCartIndex >= keranjang.length) activeCartIndex = keranjang.length - 1;
  renderKeranjang();
}

function openEditItem(index) {
  const item = keranjang[index];
  if (!item) return;
  setActiveCartRow(index);
  const produk = produkList.find(p => p.id === item.produkId) || null;
  openItemEditModal(item, {
    produk,
    onSave: ({ qty, harga, diskon, hargaTouched }) => {
      const target = keranjang[index];
      if (!target) return;
      target.qty = qty;
      target.diskonItem = diskon;
      target.hargaManual = Boolean(hargaTouched);
      target.hargaJualSnapshot = harga;
      if (target.hargaManual) {
        target.isGrosir = false;
      } else {
        applyWholesalePrice(target, produkList.find(p => p.id === target.produkId));
      }
      recalcCartItem(target);
      renderKeranjang();
      focusElement('#input-search-produk');
    },
    onDelete: () => {
      hapusItem(index);
      focusElement('#input-search-produk');
    }
  });
}

function renderKeranjang() {
  const container = document.getElementById('keranjang-content');
  if (!container) return;

  if (keranjang.length === 0) {
    container.innerHTML = `
      <div class="kasir-olsera-empty">
        <div class="kasir-olsera-empty-title">Belum ada item</div>
        <div class="kasir-olsera-empty-sub">Scan barcode atau pilih produk di panel kanan</div>
      </div>
    `;
  } else {
    container.innerHTML = `
      <div class="kasir-olsera-items">
        ${keranjang.map((it, i) => {
          const produk = produkList.find(p => p.id === it.produkId);
          const nextTier = !it.hargaManual && produk?.hargaGrosir?.length
            ? getNextWholesaleTier(produk.hargaGrosir, it.qty)
            : null;
          const showNudge = nextTier && nextTier.needQty > 0 && nextTier.needQty <= 5;
          return `
          <div data-cart-row="${i}" class="kasir-olsera-item ${i === activeCartIndex ? 'cart-row-active' : ''} ${it.produkId === lastFlashedProdukId ? 'cart-row--flash' : ''}">
            <div style="min-width:0; flex:1;">
              <button type="button" class="koi-main" data-action="edit-item" data-index="${i}" title="Klik untuk edit qty, harga, atau diskon (F6)">
                <div class="koi-name">${escapeHtml(it.nama)}</div>
                <div class="koi-sub num">
                  <span>${it.qty} &times; ${formatHargaRingkas(it.hargaJualSnapshot)}</span>
                  ${it.isGrosir ? '<span class="badge badge-info" data-grosir-badge style="font-size:10px; padding:1px 5px; margin-left:4px;">Grosir</span>' : ''}
                  ${it.diskonItem > 0 ? `<span class="kasir-item-disc">-${formatRupiah(it.diskonItem)}</span>` : ''}
                </div>
              </button>
              ${showNudge ? `<button type="button" class="kasir-wholesale-nudge num" data-action="apply-nudge" data-index="${i}" data-target-qty="${nextTier.minQty}">+${nextTier.needQty} lagi &rarr; Grosir ${formatRupiah(nextTier.harga)}</button>` : ''}
            </div>

            <div class="koi-qty">
              <div class="stepper stepper--compact">
                <button type="button" data-action="qty-minus" data-index="${i}" class="stepper-btn" aria-label="Kurangi qty">&minus;</button>
                <input type="text" inputmode="numeric" class="stepper-input num" data-qty-index="${i}" value="${it.qty}" aria-label="Qty ${escapeHtml(it.nama)}">
                <button type="button" data-action="qty-plus" data-index="${i}" class="stepper-btn" aria-label="Tambah qty">+</button>
              </div>
            </div>

            <div data-total-item class="koi-total num">${formatRupiah(it.subtotal)}</div>
          </div>
        `;
        }).join('')}
      </div>
    `;

    container.querySelectorAll('input[data-qty-index]').forEach((input) => {
      const idx = Number(input.dataset.qtyIndex);
      const syncInlineQtyRow = (item) => {
        const produk = produkList.find(p => p.id === item.produkId);
        applyWholesalePrice(item, produk);
        recalcCartItem(item);
        const row = input.closest('[data-cart-row]');
        const totalCell = row?.querySelector('[data-total-item]');
        if (totalCell) totalCell.textContent = formatRupiah(item.subtotal);
        const subEl = row?.querySelector('.koi-sub');
        const subQty = subEl?.querySelector('span:first-child');
        if (subQty) subQty.textContent = `${item.qty} \u00d7 ${formatHargaRingkas(item.hargaJualSnapshot)}`;
        if (subEl) {
          let grosirBadge = subEl.querySelector('[data-grosir-badge]');
          if (item.isGrosir && !grosirBadge) {
            grosirBadge = document.createElement('span');
            grosirBadge.className = 'badge badge-info';
            grosirBadge.setAttribute('data-grosir-badge', '');
            grosirBadge.style.cssText = 'font-size:10px; padding:1px 5px; margin-left:4px;';
            grosirBadge.textContent = 'Grosir';
            if (subQty) subQty.after(grosirBadge);
            else subEl.appendChild(grosirBadge);
          } else if (!item.isGrosir && grosirBadge) {
            grosirBadge.remove();
          }
        }
        const discSpan = row?.querySelector('.kasir-item-disc');
        if (discSpan) discSpan.textContent = `-${formatRupiah(item.diskonItem)}`;
        syncCatalogCartBadges();
        hitungTotal();
      };

      const commitQty = () => {
        const item = keranjang[idx];
        if (!item) return;
        const val = parseInt(input.value.replace(/\D/g, ''), 10);
        if (!Number.isSafeInteger(val) || val < 1) {
          input.value = String(item.qty);
          return;
        }
        item.qty = val;
        input.value = String(item.qty);
        syncInlineQtyRow(item);
      };

      input.addEventListener('focus', () => {
        setActiveCartRow(idx);
        input.select();
      });

      input.addEventListener('click', (e) => {
        e.stopPropagation();
      });

      input.addEventListener('input', () => {
        const item = keranjang[idx];
        if (!item) return;
        const raw = input.value.replace(/\D/g, '');
        if (input.value !== raw) input.value = raw;
        if (raw === '') return;
        const val = parseInt(raw, 10);
        if (!Number.isSafeInteger(val) || val < 1) return;
        item.qty = val;
        syncInlineQtyRow(item);
      });

      input.addEventListener('keydown', (e) => {
        if (['Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(e.key)) {
          e.stopPropagation();
        }
        const item = keranjang[idx];
        if (e.key === 'Enter') {
          e.preventDefault();
          commitQty();
          focusElement('#input-search-produk');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          if (item) input.value = String(item.qty);
          focusElement('#input-search-produk');
        }
      });

      input.addEventListener('blur', commitQty);
    });
  }

  syncCatalogCartBadges();
  hitungTotal();
}

function setActiveCartRow(i) {
  activeCartIndex = i;
  document.querySelectorAll('[data-cart-row]').forEach(r =>
    r.classList.toggle('cart-row-active', Number(r.dataset.cartRow) === i)
  );
}

function showInlineError(msg, where = 'footer') {
  clearInlineError();
  if (where === 'footer') {
    const el = document.getElementById('kasir-inline-error');
    if (el) {
      el.textContent = msg;
      el.style.display = 'block';
    }
  } else {
    const host = document.getElementById('produk-panel') || document.getElementById('produk-grid');
    if (host) {
      const warn = document.createElement('div');
      warn.id = 'search-error';
      warn.className = 'inline-error';
      warn.style.marginBottom = '8px';
      warn.textContent = msg;
      host.prepend(warn);
    }
  }
}

function clearInlineError() {
  const p = document.getElementById('kasir-inline-error');
  if (p) { p.style.display = 'none'; p.textContent = ''; }
  document.getElementById('search-error')?.remove();
}

async function cetakUlang() {
  if (!lastSaleId) {
    showToast('Belum ada transaksi terakhir untuk dicetak ulang', 'info');
    return;
  }
  try {
    const sale = await getPenjualan(lastSaleId);
    if (sale) {
      await cetakStruk(sale);
      const actions = document.getElementById('after-sale-actions');
      if (actions) actions.style.display = 'none';
      clearInlineError();
    }
  } catch (err) {
    showInlineError('Cetak ulang gagal: ' + err.message);
  }
}

function resetKeranjang({ focusSearch = true } = {}) {
  keranjang = [];
  activeCartIndex = -1;
  selectedResultIndex = -1;
  diskonNota = 0;
  deliveryForm = createEmptyDeliveryForm();
  editingPendingOrder = null;

  const afterSale = document.getElementById('after-sale-actions');
  if (afterSale) afterSale.style.display = 'none';
  const searchInput = document.getElementById('input-search-produk');
  if (searchInput) {
    searchInput.value = '';
    if (focusSearch) searchInput.focus();
  }
  syncHeaderCustomerUI();
  syncEditBannerUI();
  clearInlineError();
  renderProdukGrid();
  renderKeranjang();
}

function getTargetCartIndex() {
  if (activeCartIndex >= 0 && keranjang[activeCartIndex]) return activeCartIndex;
  return keranjang.length - 1;
}

let kasirShortcutReady = false;
function initKasirShortcuts() {
  if (kasirShortcutReady) return;
  kasirShortcutReady = true;
  const T = 'kasir';

  const isKasirMainView = () => Boolean(document.getElementById('kasir-root'));

  const guardModal = (fn) => () => {
    if (isAnyModalOpen()) return false;
    return fn();
  };

  const guardKasirMain = (fn) => () => {
    if (isAnyModalOpen() || !isKasirMainView()) return false;
    return fn();
  };

  // =========================================================
  // 1. Shortcut Inti 1:1 Olsera POS V2
  // =========================================================

  // F1: Fokus ke Daftar Item Pesanan (↑↓ pilih, Enter edit, Delete hapus)
  registerShortcut('f1', guardKasirMain(() => focusCartItems()), { tab: T, allowInInput: true });

  // F2 / Ctrl+A (di luar input): Fokus ke Daftar Produk (↑↓ pilih, Enter tambah)
  registerShortcut('f2', guardKasirMain(() => focusProductList()), { tab: T, allowInInput: true });
  registerShortcut('ctrl+a', guardKasirMain(() => focusProductList()), { tab: T, onlyOutsideInput: true });

  // F3: Buka/Tutup Daftar Pelanggan (toggle tutup ditangani di customer-delivery-modal.js)
  registerShortcut('f3', guardKasirMain(() => {
    openDeliveryModal();
  }), { tab: T, allowInInput: true });

  // F4 / F5 / Ctrl+B / Ctrl+F: Fokus Search Product / Scan Barcode
  const focusSearchOrScan = guardKasirMain(() => focusElement('#input-search-produk'));
  registerShortcut('f4', focusSearchOrScan, { tab: T, allowInInput: true });
  registerShortcut('f5', focusSearchOrScan, { tab: T, allowInInput: true });
  registerShortcut('ctrl+b', focusSearchOrScan, { tab: T, allowInInput: true });
  registerShortcut('ctrl+f', focusSearchOrScan, { tab: T, allowInInput: true });

  // Ctrl+P / F10 / Alt+R: Cetak / Cetak Ulang Struk
  registerShortcut('ctrl+p', guardKasirMain(() => cetakUlang()), { tab: T, allowInInput: true });
  registerShortcut('f10', guardKasirMain(() => cetakUlang()), { tab: T, allowInInput: true });
  registerShortcut('alt+r', guardKasirMain(() => cetakUlang()), { tab: T, allowInInput: true });

  // Ctrl+Z (di luar input): Lakukan Pembayaran
  registerShortcut('ctrl+z', guardKasirMain(() => {
    openCheckout();
  }), { tab: T, onlyOutsideInput: true });

  // =========================================================
  // 2. Shortcut Tambahan Keunggulan POS Kita
  // =========================================================

  // Ctrl+D / Alt+D / Alt+C: alias cepat buka Pelanggan & Delivery
  const triggerCustomerModal = guardKasirMain(() => {
    openDeliveryModal();
  });
  registerShortcut('ctrl+d', triggerCustomerModal, { tab: T, allowInInput: true });
  registerShortcut('alt+d', triggerCustomerModal, { tab: T, allowInInput: true });
  registerShortcut('alt+c', triggerCustomerModal, { tab: T, allowInInput: true });

  // Ctrl+G / Alt+V: Toggle Katalog Grid <-> List View
  const toggleCatalogViewShortcut = guardKasirMain(() => {
    setCatalogView(catalogView === 'list' ? 'grid' : 'list');
  });
  registerShortcut('ctrl+g', toggleCatalogViewShortcut, { tab: T, allowInInput: true });
  registerShortcut('alt+v', toggleCatalogViewShortcut, { tab: T, allowInInput: true });

  // F6: Buka Pop-up Edit Item (aktif / terakhir)
  registerShortcut('f6', guardKasirMain(() => {
    if (keranjang.length === 0) { showInlineError('Keranjang kosong'); return false; }
    openEditItem(getTargetCartIndex());
  }), { tab: T, allowInInput: true });

  const decQty = () => {
    const i = getTargetCartIndex();
    if (i >= 0) ubahQty(i, -1);
  };
  const incQty = () => {
    const i = getTargetCartIndex();
    if (i >= 0) ubahQty(i, 1);
  };
  registerShortcut('alt+-', guardKasirMain(decQty), { tab: T, allowInInput: true });
  registerShortcut('alt+=', guardKasirMain(incQty), { tab: T, allowInInput: true });
  registerShortcut('alt++', guardKasirMain(incQty), { tab: T, allowInInput: true });
  registerShortcut('-', guardKasirMain(decQty), { tab: T });
  registerShortcut('+', guardKasirMain(incQty), { tab: T });
  registerShortcut('=', guardKasirMain(incQty), { tab: T });
  registerShortcut('alt+arrowleft', guardKasirMain(decQty), { tab: T, allowInInput: true });
  registerShortcut('alt+arrowright', guardKasirMain(incQty), { tab: T, allowInInput: true });

  registerShortcut('delete', guardKasirMain(() => {
    const i = getTargetCartIndex();
    if (i >= 0 && keranjang[i]) hapusItem(i);
  }), { tab: T });

  // F7: Buka Pop-up Diskon Pesanan
  registerShortcut('f7', guardKasirMain(() => {
    openDiskonNotaModal();
  }), { tab: T, allowInInput: true });

  // F8: Buka Pop-up Ongkos Kirim
  registerShortcut('f8', guardKasirMain(() => {
    openDeliveryModal({ focusField: 'ongkir' });
  }), { tab: T, allowInInput: true });

  // Shift+F8: 1-klik Tunai Uang Pas (khusus pesanan toko / bukan delivery)
  registerShortcut('shift+f8', guardKasirMain(() => {
    if (isDeliveryActive()) {
      showToast('Uang Pas instan hanya tersedia untuk pesanan tanpa delivery', 'info');
      return true;
    }
    bayarTunaiUangPasInstan();
  }), { tab: T, allowInInput: true });

  // F9 / F12 / Ctrl+Enter: Buka Layar Pembayaran Olsera V2
  registerShortcut('f9', guardKasirMain(() => openCheckout()), { tab: T, allowInInput: true });
  registerShortcut('f12', guardKasirMain(() => openCheckout()), { tab: T, allowInInput: true });
  registerShortcut('ctrl+enter', guardKasirMain(() => openCheckout()), { tab: T, allowInInput: true });

  // F11 / Ctrl+S: Simpan Pending & Invoice PNG (WA)
  const triggerPendingShortcut = guardKasirMain(() => {
    simpanPendingDeliveryCepat();
  });
  registerShortcut('f11', triggerPendingShortcut, { tab: T, allowInInput: true });
  registerShortcut('ctrl+s', triggerPendingShortcut, { tab: T, allowInInput: true });

  // Ctrl+L / Alt+L: Buka Daftar Delivery / Pending Order
  registerShortcut('ctrl+l', guardModal(() => window.showDeliveryList?.()), { tab: T, allowInInput: true });
  registerShortcut('alt+l', guardModal(() => window.showDeliveryList?.()), { tab: T, allowInInput: true });

  // Ctrl+H / Alt+H: Buka Riwayat Penjualan
  registerShortcut('alt+h', guardModal(() => window.showRiwayatPenjualan()), { tab: T, allowInInput: true });
  registerShortcut('ctrl+h', guardModal(() => window.showRiwayatPenjualan()), { tab: T, allowInInput: true });

  // Ctrl+N / Alt+N: Parkir Pesanan (+) / Lihat Pesanan Diparkir
  registerShortcut('ctrl+n', guardKasirMain(() => {
    handleHoldOrList();
  }), { tab: T, allowInInput: true });
  registerShortcut('alt+n', guardKasirMain(() => {
    handleHoldOrList();
  }), { tab: T, allowInInput: true });

  registerShortcut('escape', guardKasirMain(() => {
    const search = document.getElementById('input-search-produk');
    if (document.activeElement === search) return false;
    clearInlineError();
    focusElement('#input-search-produk');
  }), { tab: T });
}

window.initKasirUI = initKasirUI;
window.resumeHeldOrder = resumeHeldOrder;
window.editPendingDeliveryOrder = editPendingDeliveryOrder;
window.loadRepeatOrderToKasir = loadRepeatOrderToKasir;
