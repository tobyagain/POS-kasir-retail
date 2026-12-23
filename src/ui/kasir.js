// UI Kasir — Olsera POS V2 Layout (auto-delivery, action icon strip, kategori bawah, keyboard-first)
import { cariByBarcode, listProduk } from '../services/productService.js';
import { simpanPenjualan, getPenjualan } from '../services/saleService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { cetakStruk } from '../services/printService.js';
import { buatPendingDelivery, countPendingDelivery } from '../services/deliveryOrderService.js';
import {
  listHeldOrders,
  countHeldOrders,
  saveHeldOrder,
  takeHeldOrder
} from '../services/holdOrderService.js';
import { getByKey } from '../data/db.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { registerShortcut, focusElement } from './keyboardShortcuts.js';
import { hitungTotalTagihan, validateDeliveryInput } from '../core/checkout.js';
import { openCustomerDeliveryModal } from './customer-delivery-modal.js';
import { openCheckoutModal, openTransactionDoneModal } from './checkout-modal.js';
import { openItemEditModal } from './item-edit-modal.js';
import { openHoldOrdersModal } from './hold-orders-modal.js';
import { showInvoiceModal } from './invoice-modal.js';
import { escapeHtml, formatRupiah, showToast } from './utils.js';

const PREF_CART_SIDE = 'pos_kasir_cart_side';
const PREF_CATALOG_VIEW = 'pos_kasir_catalog_view';
const DISKON_MODAL_ID = 'diskon-nota-modal';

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
let cartSide = readCartSidePref(); // 'left' (default ala OlseraPOS V2) | 'right'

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
    shiftAktif = shiftTerbaru;
  }

  produkList = await listProduk({ aktif: true });
  await loadMetodeBayarAktif();

  if (kasirRendered && document.getElementById('input-search-produk')) {
    cartSide = readCartSidePref();
    catalogView = readCatalogViewPref();
    const kasirRoot = document.getElementById('kasir-root');
    if (kasirRoot) kasirRoot.classList.toggle('kasir-layout--cart-right', cartSide === 'right');
    bindKasirPanelDelegation();
    syncHeaderCustomerUI();
    syncCatalogViewUI();
    syncStockFilterUI();
    renderProdukGrid(document.getElementById('input-search-produk')?.value.trim().toLowerCase() || '');
    renderKeranjang();
    refreshDeliveryBadge();
    if (!isAnyModalOpen()) {
      document.getElementById('input-search-produk')?.focus();
    }
  } else {
    cartSide = readCartSidePref();
    catalogView = readCatalogViewPref();
    await renderKasir();
    kasirRendered = true;
  }

  initKasirShortcuts();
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
    if (action === 'quick-exact-cash') bayarTunaiUangPasInstan();
    if (action === 'quick-pending-delivery') simpanPendingDeliveryCepat();
    if (action === 'hold-or-list') handleHoldOrList();
    if (action === 'open-hold-list') openHoldList();
    if (action === 'reset-keranjang') resetKeranjang();
    if (action === 'cetak-ulang') cetakUlang();
    if (action === 'hapus-item') hapusItem(index);
    if (action === 'edit-item') openEditItem(index);
    if (action === 'qty-minus') ubahQty(index, -1);
    if (action === 'qty-plus') ubahQty(index, 1);
    if (action === 'toggle-zero-stock') {
      hideZeroStock = !hideZeroStock;
      try {
        localStorage.setItem('pos_hide_zero_stock', hideZeroStock ? '1' : '0');
      } catch {
        // Abaikan jika storage dibatasi
      }
      selectedResultIndex = -1;
      syncStockFilterUI();
      const q = document.getElementById('input-search-produk')?.value.trim().toLowerCase() || '';
      renderProdukGrid(q);
    }
    if (action === 'catalog-view') {
      setCatalogView(btn.dataset.view === 'list' ? 'list' : 'grid');
    }
    if (action === 'produk-row') {
      const produk = produkList.find(p => p.id === btn.dataset.produkId);
      if (produk) tambahKeKeranjangDanRefocus(produk);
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

          <!-- 2. Header Tabel Gelap Kontras -->
          <div class="kasir-olsera-thead" aria-hidden="true">
            <span class="kot-item">Item</span>
            <span class="kot-qty">Qty</span>
            <span class="kot-total">Jumlah</span>
          </div>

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

            <button type="button" class="kasir-circle-action kasir-circle-action--danger" data-action="reset-keranjang" title="Void / Buang Keranjang (tanpa parkir)">
              <span class="kasir-circle-icon kasir-circle-icon--danger">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </span>
              <span class="kasir-circle-label">Void</span>
            </button>
          </div>

          <!-- 5. Tombol BAYAR HIJAU RAKSASA -->
          <button type="button" data-action="open-checkout" id="btn-checkout" class="kasir-btn-pay-olsera" title="Lakukan Pembayaran (Ctrl+Z / F9 / F12)">
            <span id="label-total" class="num kasir-btn-pay-amount">Rp 0</span>
            <span class="kasir-btn-pay-hint">BAYAR &middot; Ctrl+Z / F12</span>
          </button>
        </div>
      </div>

      <!-- PANEL KANAN (~68-72%): KATALOG PRODUK + KATEGORI DI BAWAH -->
      <div id="kasir-catalog-col" class="kasir-col kasir-catalog-col kasir-olsera-catalog-col">
        <div class="kasir-olsera-catalog-card">
          <!-- Top Bar Katalog -->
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

            <div class="view-toggle" role="group" aria-label="Tampilan katalog">
              <button type="button" id="btn-view-grid" class="view-toggle-btn ${catalogView === 'grid' ? 'active' : ''}" data-action="catalog-view" data-view="grid" title="Tampilan Grid (Ctrl+G)" aria-label="Tampilan Grid" aria-pressed="${catalogView === 'grid'}">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="7" height="7" rx="1"></rect>
                  <rect x="14" y="3" width="7" height="7" rx="1"></rect>
                  <rect x="3" y="14" width="7" height="7" rx="1"></rect>
                  <rect x="14" y="14" width="7" height="7" rx="1"></rect>
                </svg>
              </button>
              <button type="button" id="btn-view-list" class="view-toggle-btn ${catalogView === 'list' ? 'active' : ''}" data-action="catalog-view" data-view="list" title="Tampilan List (Ctrl+G)" aria-label="Tampilan List" aria-pressed="${catalogView === 'list'}">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
              id="btn-toggle-zero-stock"
              class="kasir-filter-icon-btn ${hideZeroStock ? 'active' : ''}"
              data-action="toggle-zero-stock"
              title="Filter stok &gt; 0 (sembunyikan stok kosong)"
              aria-label="Sembunyikan produk stok 0"
              aria-pressed="${hideZeroStock}">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon>
              </svg>
            </button>
          </div>

          <!-- Area Produk (scrollable, latar netral/aksen lembut) -->
          <div id="produk-panel" class="kasir-olsera-produk-area" tabindex="-1" aria-label="Daftar produk">
            <div id="produk-grid" class="${catalogView === 'list' ? 'produk-list-wrap' : 'produk-grid produk-grid--olsera'}"></div>
          </div>
        </div>
      </div>
    </div>
  `;

  bindKasirPanelDelegation();
  bindKasirInputs();
  syncHeaderCustomerUI();
  syncCatalogViewUI();
  syncStockFilterUI();
  renderProdukGrid();
  renderKeranjang();
  refreshDeliveryBadge();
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
    renderProdukGrid(inputSearch.value.trim().toLowerCase());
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
      inputSearch.value = '';
      selectedResultIndex = -1;
      renderProdukGrid();
      return;
    }
    if (e.key !== 'Enter' || !query) return;

    e.preventDefault();

    const rows = currentResultRows();
    if (selectedResultIndex >= 0 && rows[selectedResultIndex]) {
      const produk = produkList.find(p => p.id === rows[selectedResultIndex].dataset.produkId);
      if (produk) { tambahKeKeranjangDanRefocus(produk); return; }
    }

    const byBarcode = await cariByBarcode(query);
    if (byBarcode) { tambahKeKeranjangDanRefocus(byBarcode); return; }

    const q = query.toLowerCase();
    const byNama = produkList.find(p =>
      p.nama.toLowerCase().includes(q) || (p.barcode || '').toLowerCase().includes(q)
    );
    if (byNama) { tambahKeKeranjangDanRefocus(byNama); return; }

    showInlineError('Produk tidak ditemukan', 'search');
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
        if (produk) tambahKeKeranjangDanRefocus(produk);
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
          <div class="pos-modal-subtitle">Potongan harga untuk seluruh nota (Rp).</div>
        </div>
        <button type="button" class="pos-modal-close" data-dm-close aria-label="Tutup">&times;</button>
      </div>
      <div class="pos-modal-body" style="display:flex; flex-direction:column; gap:12px;">
        <div id="dm-error" class="inline-error" style="display:none;"></div>
        <div class="iem-field">
          <label for="dm-diskon-input">Diskon Nota (Rp)</label>
          <input type="text" inputmode="numeric" id="dm-diskon-input" class="num iem-input" style="font-size:20px; padding:10px 12px;" value="${current.toLocaleString('id-ID')}">
        </div>
        <div class="dm-summary">
          <div class="dm-summary-row">
            <span>Subtotal Barang</span>
            <span class="num">${formatRupiah(subtotal)}</span>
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
  const errEl = overlay.querySelector('#dm-error');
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

  const close = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    if (!isAnyModalOpen()) focusElement('#input-search-produk');
  };

  const apply = (valOverride) => {
    const val = valOverride !== undefined ? valOverride : readNumericInput(inputEl);
    if (!Number.isSafeInteger(val) || val < 0) {
      showErr('Nominal diskon harus bilangan bulat >= 0');
      inputEl.focus();
      inputEl.select();
      return;
    }
    if (subtotal > 0 && val > subtotal) {
      showErr('Diskon nota tidak boleh melebihi subtotal barang');
      inputEl.focus();
      inputEl.select();
      return;
    }
    diskonNota = val;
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
    const val = readNumericInput(inputEl);
    const safeVal = Number.isSafeInteger(val) && val >= 0 ? val : 0;
    if (previewEl) {
      previewEl.textContent = formatRupiah(hitungTotalTagihan(subtotal, safeVal, getActiveOngkir()));
    }
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-dm-close]')) {
      close();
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
    onDeliveryUpdated: (updated) => {
      if (updated && typeof updated === 'object') {
        deliveryForm = {
          customerId: updated.customerId || null,
          nama: updated.nama || '',
          telepon: updated.telepon || '',
          alamat: updated.alamat || '',
          kurir: updated.kurir || 'Kurir Lokal',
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
      produkList = await listProduk({ aktif: true });
      resetKeranjang({ focusSearch: false });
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
    const savedSale = await simpanPenjualan({
      shiftId: shiftAktif.id,
      items: keranjang,
      diskonNota: getDiskonNota(),
      ongkir: 0,
      tipeOrder: 'walkin',
      delivery: null,
      pembayaran: [{ metode: 'tunai', jumlah: total }],
      kasir: shiftAktif.kasir
    });

    lastSaleId = savedSale?.id || null;
    produkList = await listProduk({ aktif: true });

    resetKeranjang({ focusSearch: false });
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

async function simpanPendingDeliveryCepat() {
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
        resi: '',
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

function syncHoldUI(heldCount = countHeldOrders()) {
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

function handleHoldOrList() {
  if (keranjang.length === 0) {
    openHoldList();
    return;
  }

  const held = saveHeldOrder({
    items: keranjang,
    diskonNota: getDiskonNota(),
    deliveryForm: hasAnyCustomerDraft() ? { ...deliveryForm } : null,
    kasir: shiftAktif?.kasir || ''
  });
  resetKeranjang();
  refreshDeliveryBadge();
  showToast(`${held.label} diparkir (${held.totalQty} item) — siap layani pembeli berikutnya`, 'success');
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
  if (!shiftAktif) {
    const shiftTerbaru = await getShiftTerbuka();
    if (!shiftTerbaru) {
      showToast('Buka shift terlebih dahulu sebelum melanjutkan pesanan', 'warn');
      return false;
    }
    shiftAktif = shiftTerbaru;
  }

  const candidate = listHeldOrders().find(o => o.id === orderId);
  if (!candidate) {
    showToast('Pesanan diparkir tidak ditemukan', 'warn');
    await refreshDeliveryBadge();
    return false;
  }

  let prevHeld = null;
  if (keranjang.length > 0) {
    prevHeld = saveHeldOrder({
      items: keranjang,
      diskonNota: getDiskonNota(),
      deliveryForm: hasAnyCustomerDraft() ? { ...deliveryForm } : null,
      kasir: shiftAktif?.kasir || ''
    });
  }

  const order = takeHeldOrder(orderId);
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
  activeCartIndex = keranjang.length - 1;
  selectedResultIndex = -1;

  if (!document.getElementById('kasir-root')) {
    await initKasirUI();
  } else {
    syncHeaderCustomerUI();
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
  const heldCount = countHeldOrders();
  syncHoldUI(heldCount);

  const badge = document.getElementById('badge-pending-delivery');
  if (!badge) return;
  try {
    const pendingCount = await countPendingDelivery();
    const totalCount = pendingCount + heldCount;
    if (totalCount > 0) {
      badge.textContent = String(totalCount);
      badge.style.display = 'inline-flex';
    } else {
      badge.textContent = '0';
      badge.style.display = 'none';
    }
  } catch (err) {
    console.warn('Gagal memuat counter delivery:', err);
    if (heldCount > 0) {
      badge.textContent = String(heldCount);
      badge.style.display = 'inline-flex';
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

function setCatalogView(view) {
  catalogView = view === 'list' ? 'list' : 'grid';
  saveCatalogViewPref(catalogView);
  selectedResultIndex = -1;
  syncCatalogViewUI();
  const q = document.getElementById('input-search-produk')?.value.trim().toLowerCase() || '';
  renderProdukGrid(q);
}

function renderProdukGrid(searchQuery = '') {
  const grid = document.getElementById('produk-grid');
  if (!grid) return;

  grid.className = catalogView === 'list' ? 'produk-list-wrap' : 'produk-grid produk-grid--olsera';

  let filtered = produkList;
  if (hideZeroStock) {
    filtered = filtered.filter(p => (p.stok || 0) > 0);
  }
  if (searchQuery) {
    filtered = filtered.filter(p =>
      p.nama.toLowerCase().includes(searchQuery) ||
      (p.barcode && p.barcode.toLowerCase().includes(searchQuery))
    );
  }

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="text-gray text-center" style="grid-column:1/-1; padding:2.5rem;">Tidak ada produk yang cocok</div>';
    return;
  }

  if (catalogView === 'list') {
    const rowsHtml = filtered.slice(0, 150).map(p => {
      const stokCls = p.stok <= 0 ? 'olsera-stok--empty' : p.stok <= (p.stokMin || 5) ? 'olsera-stok--low' : '';
      const katText = (p.kategori || '').trim();
      return `
        <tr data-action="produk-row" data-produk-id="${escapeHtml(p.id)}" class="produk-list-row">
          <td class="produk-list-name">
            <div>${escapeHtml(p.nama)}</div>
            ${p.barcode ? `<span class="produk-card-code">${escapeHtml(p.barcode)}</span>` : ''}
          </td>
          <td class="produk-list-cat">${katText ? escapeHtml(katText) : '<span class="text-gray">-</span>'}</td>
          <td class="text-center num"><span class="olsera-stok-num ${stokCls}">${p.stok}</span></td>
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
    return;
  }

  grid.innerHTML = filtered.slice(0, 120).map(p => {
    const stokVal = Number(p.stok || 0);
    const stokCls = stokVal <= 0 ? 'olsera-stok--empty' : stokVal <= (p.stokMin || 5) ? 'olsera-stok--low' : '';
    return `
      <div data-action="produk-row" data-produk-id="${escapeHtml(p.id)}" class="produk-card produk-card--olsera" title="${escapeHtml(p.nama)}">
        <div class="produk-card-olsera-name">${escapeHtml(p.nama)}</div>
        <div class="produk-card-olsera-foot">
          <span class="olsera-stok-num num ${stokCls}">${stokVal}</span>
          <span class="olsera-price-num num">${formatHargaRingkas(p.hargaJual)}</span>
        </div>
      </div>
    `;
  }).join('');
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
    inputSearch.value = '';
    selectedResultIndex = -1;
    renderProdukGrid();
    inputSearch.focus();
  }
}

function tambahKeKeranjang(produk) {
  const existing = keranjang.find(it => it.produkId === produk.id);
  if (existing) {
    existing.qty++;
    existing.subtotal = existing.qty * existing.hargaJualSnapshot - existing.diskonItem;
  } else {
    if ((produk.stok || 0) <= 0) {
      showToast(`Stok sistem "${produk.nama}" 0 — pastikan barang fisik tersedia`, 'warn');
    }
    keranjang.push({
      produkId: produk.id,
      nama: produk.nama,
      qty: 1,
      hargaJualSnapshot: produk.hargaJual,
      hppSnapshot: produk.hpp,
      diskonItem: 0,
      subtotal: produk.hargaJual
    });
  }
  activeCartIndex = keranjang.length - 1;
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
    it.subtotal = it.qty * it.hargaJualSnapshot - it.diskonItem;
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
  openItemEditModal(item, {
    onSave: ({ qty, hargaJualSnapshot, diskonItem, subtotal }) => {
      if (!keranjang[index]) return;
      keranjang[index].qty = qty;
      keranjang[index].hargaJualSnapshot = hargaJualSnapshot;
      keranjang[index].diskonItem = diskonItem;
      keranjang[index].subtotal = subtotal;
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
        ${keranjang.map((it, i) => `
          <div data-cart-row="${i}" class="kasir-olsera-item ${i === activeCartIndex ? 'cart-row-active' : ''}">
            <button type="button" class="koi-main" data-action="edit-item" data-index="${i}" title="Klik untuk edit qty, harga, atau diskon (F6)">
              <div class="koi-name">${escapeHtml(it.nama)}</div>
              <div class="koi-sub num">
                <span>${it.qty} &times; ${formatHargaRingkas(it.hargaJualSnapshot)}</span>
                ${it.diskonItem > 0 ? `<span class="kasir-item-disc">-${formatRupiah(it.diskonItem)}</span>` : ''}
              </div>
            </button>

            <div class="koi-qty">
              <div class="stepper stepper--compact">
                <button type="button" data-action="qty-minus" data-index="${i}" class="stepper-btn" aria-label="Kurangi qty">&minus;</button>
                <input type="text" inputmode="numeric" class="stepper-input num" data-qty-index="${i}" value="${it.qty}" aria-label="Qty ${escapeHtml(it.nama)}">
                <button type="button" data-action="qty-plus" data-index="${i}" class="stepper-btn" aria-label="Tambah qty">+</button>
              </div>
            </div>

            <div data-total-item class="koi-total num">${formatRupiah(it.subtotal)}</div>
          </div>
        `).join('')}
      </div>
    `;

    container.querySelectorAll('input[data-qty-index]').forEach((input) => {
      const idx = Number(input.dataset.qtyIndex);
      const commitQty = () => {
        const item = keranjang[idx];
        if (!item) return;
        const val = parseInt(input.value.replace(/\D/g, ''), 10);
        if (!Number.isSafeInteger(val) || val < 1) {
          input.value = String(item.qty);
          return;
        }
        item.qty = val;
        item.subtotal = Math.max(0, item.qty * item.hargaJualSnapshot - item.diskonItem);
        input.value = String(item.qty);
        const row = input.closest('[data-cart-row]');
        const totalCell = row?.querySelector('[data-total-item]');
        if (totalCell) totalCell.textContent = formatRupiah(item.subtotal);
        const subQty = row?.querySelector('.koi-sub > span:first-child');
        if (subQty) subQty.textContent = `${item.qty} \u00d7 ${formatHargaRingkas(item.hargaJualSnapshot)}`;
        hitungTotal();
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
        item.subtotal = Math.max(0, item.qty * item.hargaJualSnapshot - item.diskonItem);
        const row = input.closest('[data-cart-row]');
        const totalCell = row?.querySelector('[data-total-item]');
        if (totalCell) totalCell.textContent = formatRupiah(item.subtotal);
        const subQty = row?.querySelector('.koi-sub > span:first-child');
        if (subQty) subQty.textContent = `${item.qty} \u00d7 ${formatHargaRingkas(item.hargaJualSnapshot)}`;
        hitungTotal();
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

  const afterSale = document.getElementById('after-sale-actions');
  if (afterSale) afterSale.style.display = 'none';
  const searchInput = document.getElementById('input-search-produk');
  if (searchInput) {
    searchInput.value = '';
    if (focusSearch) searchInput.focus();
  }
  syncHeaderCustomerUI();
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

  const guardModal = (fn) => () => {
    if (isAnyModalOpen()) return false;
    return fn();
  };

  // =========================================================
  // 1. Shortcut Inti 1:1 Olsera POS V2
  // =========================================================

  // F1: Fokus ke Daftar Item Pesanan (↑↓ pilih, Enter edit, Delete hapus)
  registerShortcut('f1', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    return focusCartItems();
  }), { tab: T, allowInInput: true });

  // F2 / Ctrl+A (di luar input): Fokus ke Daftar Produk (↑↓ pilih, Enter tambah)
  registerShortcut('f2', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    return focusProductList();
  }), { tab: T, allowInInput: true });
  registerShortcut('ctrl+a', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    return focusProductList();
  }), { tab: T, onlyOutsideInput: true });

  // F3: Buka/Tutup Daftar Pelanggan (toggle tutup ditangani di customer-delivery-modal.js)
  registerShortcut('f3', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    openDeliveryModal();
  }), { tab: T, allowInInput: true });

  // F4 / F5 / Ctrl+B / Ctrl+F: Fokus Search Product / Scan Barcode
  const focusSearchOrScan = guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    return focusElement('#input-search-produk');
  });
  registerShortcut('f4', focusSearchOrScan, { tab: T, allowInInput: true });
  registerShortcut('f5', focusSearchOrScan, { tab: T, allowInInput: true });
  registerShortcut('ctrl+b', focusSearchOrScan, { tab: T, allowInInput: true });
  registerShortcut('ctrl+f', focusSearchOrScan, { tab: T, allowInInput: true });

  // Ctrl+P / F10 / Alt+R: Cetak / Cetak Ulang Struk
  registerShortcut('ctrl+p', guardModal(() => cetakUlang()), { tab: T, allowInInput: true });
  registerShortcut('f10', guardModal(() => cetakUlang()), { tab: T, allowInInput: true });
  registerShortcut('alt+r', guardModal(() => cetakUlang()), { tab: T, allowInInput: true });

  // Ctrl+Z (di luar input): Lakukan Pembayaran
  registerShortcut('ctrl+z', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    openCheckout();
  }), { tab: T, onlyOutsideInput: true });

  // =========================================================
  // 2. Shortcut Tambahan Keunggulan POS Kita
  // =========================================================

  // Ctrl+D / Alt+D / Alt+C: alias cepat buka Pelanggan & Delivery
  const triggerCustomerModal = guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    openDeliveryModal();
  });
  registerShortcut('ctrl+d', triggerCustomerModal, { tab: T, allowInInput: true });
  registerShortcut('alt+d', triggerCustomerModal, { tab: T, allowInInput: true });
  registerShortcut('alt+c', triggerCustomerModal, { tab: T, allowInInput: true });

  // Ctrl+G / Alt+V: Toggle Katalog Grid <-> List View
  const toggleCatalogViewShortcut = guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    setCatalogView(catalogView === 'list' ? 'grid' : 'list');
  });
  registerShortcut('ctrl+g', toggleCatalogViewShortcut, { tab: T, allowInInput: true });
  registerShortcut('alt+v', toggleCatalogViewShortcut, { tab: T, allowInInput: true });

  // F6: Buka Pop-up Edit Item (aktif / terakhir)
  registerShortcut('f6', guardModal(() => {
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
  registerShortcut('alt+-', guardModal(decQty), { tab: T, allowInInput: true });
  registerShortcut('alt+=', guardModal(incQty), { tab: T, allowInInput: true });
  registerShortcut('alt++', guardModal(incQty), { tab: T, allowInInput: true });
  registerShortcut('-', guardModal(decQty), { tab: T });
  registerShortcut('+', guardModal(incQty), { tab: T });
  registerShortcut('=', guardModal(incQty), { tab: T });
  registerShortcut('alt+arrowleft', guardModal(decQty), { tab: T, allowInInput: true });
  registerShortcut('alt+arrowright', guardModal(incQty), { tab: T, allowInInput: true });

  registerShortcut('delete', guardModal(() => {
    const i = getTargetCartIndex();
    if (i >= 0 && keranjang[i]) hapusItem(i);
  }), { tab: T });

  // F7: Buka Pop-up Diskon Pesanan
  registerShortcut('f7', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    openDiskonNotaModal();
  }), { tab: T, allowInInput: true });

  // F8: Buka Pop-up Ongkos Kirim
  registerShortcut('f8', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    openDeliveryModal({ focusField: 'ongkir' });
  }), { tab: T, allowInInput: true });

  // Shift+F8: 1-klik Tunai Uang Pas (khusus pesanan toko / bukan delivery)
  registerShortcut('shift+f8', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    if (isDeliveryActive()) {
      showToast('Uang Pas instan hanya tersedia untuk pesanan tanpa delivery', 'info');
      return true;
    }
    bayarTunaiUangPasInstan();
  }), { tab: T, allowInInput: true });

  // F9 / F12 / Ctrl+Enter: Buka Layar Pembayaran Olsera V2
  registerShortcut('f9', guardModal(() => openCheckout()), { tab: T, allowInInput: true });
  registerShortcut('f12', guardModal(() => openCheckout()), { tab: T, allowInInput: true });
  registerShortcut('ctrl+enter', guardModal(() => openCheckout()), { tab: T, allowInInput: true });

  // F11 / Ctrl+S: Simpan Pending & Invoice PNG (WA)
  const triggerPendingShortcut = guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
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
  registerShortcut('ctrl+n', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    handleHoldOrList();
  }), { tab: T, allowInInput: true });
  registerShortcut('alt+n', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    handleHoldOrList();
  }), { tab: T, allowInInput: true });

  registerShortcut('escape', guardModal(() => {
    const search = document.getElementById('input-search-produk');
    if (document.activeElement === search) return false;
    clearInlineError();
    focusElement('#input-search-produk');
  }), { tab: T });
}

window.initKasirUI = initKasirUI;
window.resumeHeldOrder = resumeHeldOrder;
