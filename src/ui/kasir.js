// UI Kasir — Spacious OlseraPOS-style workspace, pop-up Pelanggan & Checkout, keyboard-first
import { cariByBarcode, listProduk } from '../services/productService.js';
import { simpanPenjualan, getPenjualan } from '../services/saleService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { cetakStruk } from '../services/printService.js';
import { buatPendingDelivery, countPendingDelivery } from '../services/deliveryOrderService.js';
import { getByKey } from '../data/db.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { registerShortcut, focusElement } from './keyboardShortcuts.js';
import { hitungTotalTagihan, validateDeliveryInput } from '../core/checkout.js';
import { openCustomerDeliveryModal } from './customer-delivery-modal.js';
import { openCheckoutModal } from './checkout-modal.js';
import { openItemEditModal } from './item-edit-modal.js';
import { showInvoiceModal } from './invoice-modal.js';
import { escapeHtml, formatRupiah, showToast } from './utils.js';

const PREF_CART_SIDE = 'pos_kasir_cart_side';
const PREF_CATALOG_VIEW = 'pos_kasir_catalog_view';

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
let activeKategori = '';
let selectedResultIndex = -1;
let activeCartIndex = -1;
let lastSaleId = null;
let kasirRendered = false;
let quickActionBusy = false;
let hideZeroStock = (() => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('pos_hide_zero_stock') === '1';
  } catch {
    return false;
  }
})();
let catalogView = readCatalogViewPref(); // 'grid' | 'list'
let cartSide = readCartSidePref(); // 'left' (default ala OlseraPOS) | 'right'

// State Delivery (dipertahankan saat pindah tab & di-reset saat resetKeranjang / ganti shift)
let orderMode = 'walkin'; // 'walkin' | 'delivery'
let deliveryForm = createEmptyDeliveryForm();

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
    activeKategori = '';
    orderMode = 'walkin';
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
    bindNumericInput(document.getElementById('input-diskon-nota'));
    syncDeliveryUI();
    syncCatalogViewUI();
    renderCategoryChips();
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
    if (action === 'mode-walkin') setOrderMode('walkin');
    if (action === 'mode-delivery') setOrderMode('delivery');
    if (action === 'open-delivery-modal') openDeliveryModal();
    if (action === 'clear-delivery') clearDeliveryForm();
    if (action === 'open-checkout') openCheckout();
    if (action === 'quick-exact-cash') bayarTunaiUangPasInstan();
    if (action === 'quick-pending-delivery') simpanPendingDeliveryCepat();
    if (action === 'reset-keranjang') resetKeranjang();
    if (action === 'cetak-ulang') cetakUlang();
    if (action === 'hapus-item') hapusItem(index);
    if (action === 'edit-item') openEditItem(index);
    if (action === 'qty-minus') ubahQty(index, -1);
    if (action === 'qty-plus') ubahQty(index, 1);
    if (action === 'catalog-view') {
      setCatalogView(btn.dataset.view === 'list' ? 'list' : 'grid');
    }
    if (action === 'filter-kategori') {
      activeKategori = btn.dataset.kategori || '';
      renderCategoryChips();
      const q = document.getElementById('input-search-produk')?.value.trim().toLowerCase() || '';
      renderProdukGrid(q);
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
    <div id="kasir-root" class="kasir-layout ${cartSide === 'right' ? 'kasir-layout--cart-right' : ''}">
      <!-- KIRI (default ala OlseraPOS): PANEL PESANAN / KERANJANG -->
      <div id="kasir-cart-col" class="kasir-col kasir-cart-col kasir-right-col">
        <!-- 1. Bar Atas (~42px) -->
        <div class="kasir-topbar">
          <div class="kasir-mode-toggle" role="tablist" aria-label="Tipe Order">
            <button type="button" role="tab" id="btn-mode-walkin" data-action="mode-walkin" class="kasir-mode-btn active" aria-selected="true">
              Toko
            </button>
            <button type="button" role="tab" id="btn-mode-delivery" data-action="mode-delivery" class="kasir-mode-btn" aria-selected="false" title="Toggle Toko / Delivery (Ctrl+D / Alt+D)">
              Delivery <span class="shortcut-hint">Ctrl+D</span>
            </button>
          </div>
          <button type="button" class="secondary btn-sm kasir-topbar-btn" data-action="delivery-list" title="Daftar Delivery / Pending Order (Ctrl+L / Alt+L)">
            Delivery
            <span id="badge-pending-delivery" class="dlv-badge-count" style="display:none;">0</span>
          </button>
          <button type="button" class="secondary btn-sm kasir-topbar-btn" data-action="riwayat" title="Riwayat Penjualan (Ctrl+H / Alt+H)">
            Riwayat
          </button>
        </div>

        <!-- 2. Strip Pelanggan Delivery (HANYA muncul saat mode Delivery) -->
        <div id="delivery-strip-wrap" style="display:none; flex-shrink:0;"></div>

        <!-- 3. Daftar Item Keranjang (flex: 1 PENUH) -->
        <div id="kasir-cart-zone" class="kasir-zone kasir-cart-zone">
          <div class="kasir-cart-head">
            <div style="display:flex; align-items:center; gap:7px;">
              <span class="kasir-section-title">Keranjang</span>
              <span id="cart-summary-badge" class="badge badge-neutral">0 item</span>
            </div>
            <span class="kasir-cart-tip" title="Klik item untuk ubah qty, harga, atau diskon (F6)">Klik item: edit <span class="shortcut-hint">F6</span></span>
          </div>

          <div id="keranjang-content" class="kasir-cart-scroll"></div>
        </div>

        <!-- 4. Footer Keranjang (menempel bawah) -->
        <div class="kasir-zone kasir-footer">
          <div id="kasir-inline-error" class="inline-error" style="display:none; margin-bottom:8px;"></div>

          <div class="kasir-summary-row">
            <span>Subtotal Barang</span>
            <span id="label-subtotal-barang" class="num" style="font-weight:700; color:var(--text);">Rp 0</span>
          </div>
          <div class="kasir-summary-row">
            <label for="input-diskon-nota" style="margin:0; font-weight:600; color:var(--text-soft);">Diskon Nota <span class="shortcut-hint">F7</span></label>
            <input type="text" inputmode="numeric" id="input-diskon-nota" value="0" class="num kasir-diskon-input">
          </div>
          <div id="row-summary-ongkir" class="kasir-summary-row" style="display:none;">
            <span>Ongkir</span>
            <span id="label-summary-ongkir" class="num" style="font-weight:700; color:var(--text);">Rp 0</span>
          </div>

          <div class="kasir-total-box">
            <span class="kasir-total-label">TOTAL</span>
            <span id="label-total" class="num kasir-total-value">Rp 0</span>
          </div>

          <div id="after-sale-actions" style="display:none; margin-bottom:7px;">
            <button type="button" data-action="cetak-ulang" class="kasir-reprint-btn" title="Cetak Ulang Struk Terakhir (F10 / Ctrl+P)">
              Cetak Ulang Struk Terakhir <span class="shortcut-hint">F10 / Ctrl+P</span>
            </button>
          </div>

          <button type="button" data-action="open-checkout" id="btn-checkout" class="primary kasir-btn-pay">
            BAYAR <span class="shortcut-hint shortcut-hint--invert">F9 / F12</span>
          </button>

          <div id="kasir-sub-actions-walkin" class="kasir-sub-actions">
            <button type="button" class="secondary kasir-sub-btn kasir-sub-btn--ok" data-action="quick-exact-cash" id="btn-quick-exact-cash" title="1-klik bayar tunai uang pas (Shift+F8)">
              Uang Pas <span class="shortcut-hint">Shift+F8</span>
            </button>
            <button type="button" class="secondary kasir-sub-btn" data-action="reset-keranjang" title="Transaksi Baru (Ctrl+N / Alt+N)">
              Baru <span class="shortcut-hint">Ctrl+N</span>
            </button>
          </div>

          <div id="kasir-sub-actions-delivery" class="kasir-sub-actions" style="display:none;">
            <button type="button" class="secondary kasir-sub-btn kasir-sub-btn--warn" data-action="quick-pending-delivery" id="btn-quick-pending-delivery" title="Simpan pending &amp; buka invoice PNG (F11 / Ctrl+S)">
              Pending &amp; Invoice <span class="shortcut-hint">F11</span>
            </button>
            <button type="button" class="secondary kasir-sub-btn" data-action="reset-keranjang" title="Transaksi Baru (Ctrl+N / Alt+N)">
              Baru <span class="shortcut-hint">Ctrl+N</span>
            </button>
          </div>
        </div>
      </div>

      <!-- KANAN (default ala OlseraPOS): KATALOG PRODUK (GRID / LIST) -->
      <div id="kasir-catalog-col" class="kasir-col kasir-catalog-col">
        <div class="kasir-zone" style="padding:12px;">
          <div class="kasir-search-row">
            <div class="search-wrap">
              <span class="search-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="11" cy="11" r="8"></circle>
                  <path d="m21 21-4.3-4.3"></path>
                </svg>
              </span>
              <input
                type="text"
                id="input-search-produk"
                placeholder="Scan barcode atau ketik nama / SKU produk…"
                autofocus>
            </div>
            <div class="view-toggle" role="group" aria-label="Tampilan katalog">
              <button type="button" id="btn-view-grid" class="view-toggle-btn ${catalogView === 'grid' ? 'active' : ''}" data-action="catalog-view" data-view="grid" title="Tampilan Grid (F3)" aria-label="Tampilan Grid" aria-pressed="${catalogView === 'grid'}">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="7" height="7" rx="1"></rect>
                  <rect x="14" y="3" width="7" height="7" rx="1"></rect>
                  <rect x="3" y="14" width="7" height="7" rx="1"></rect>
                  <rect x="14" y="14" width="7" height="7" rx="1"></rect>
                </svg>
              </button>
              <button type="button" id="btn-view-list" class="view-toggle-btn ${catalogView === 'list' ? 'active' : ''}" data-action="catalog-view" data-view="list" title="Tampilan List (F3)" aria-label="Tampilan List" aria-pressed="${catalogView === 'list'}">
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
            <label class="stock-filter-toggle" title="Sembunyikan produk dengan stok 0">
              <input type="checkbox" id="toggle-hide-zero-stock" ${hideZeroStock ? 'checked' : ''}>
              <span>Sembunyikan stok 0</span>
            </label>
          </div>
          <div class="kasir-shortcut-bar">
            <span><span class="shortcut-hint">F2</span> cari</span>
            <span><span class="shortcut-hint">F3</span> grid/list</span>
            <span><span class="shortcut-hint">↑↓ Enter</span> tambah</span>
            <span><span class="shortcut-hint">F4</span> pelanggan</span>
            <span><span class="shortcut-hint">F6</span> edit item</span>
            <span><span class="shortcut-hint">F9/F12</span> bayar</span>
            <span><span class="shortcut-hint">Esc</span> bersih</span>
          </div>
          <div class="kasir-cat-row" id="kasir-cat-row">
            <div id="kasir-category-chips" class="chip-bar"></div>
            <select id="kasir-category-select" class="cat-more-select" style="display:none;" aria-label="Kategori lainnya"></select>
          </div>
        </div>

        <div id="produk-panel" class="kasir-zone" style="padding:12px; flex:1; overflow-y:auto; min-height:0;">
          <div id="produk-grid" class="${catalogView === 'list' ? 'produk-list-wrap' : 'produk-grid'}"></div>
        </div>
      </div>
    </div>
  `;

  bindKasirPanelDelegation();
  bindKasirInputs();
  bindNumericInput(document.getElementById('input-diskon-nota'));
  syncDeliveryUI();
  syncCatalogViewUI();
  renderCategoryChips();
  renderProdukGrid();
  renderKeranjang();
  refreshDeliveryBadge();
}

function renderCategoryChips() {
  const row = document.getElementById('kasir-cat-row');
  const bar = document.getElementById('kasir-category-chips');
  const select = document.getElementById('kasir-category-select');
  if (!bar) return;

  const counts = new Map();
  for (const p of produkList) {
    const c = (p.kategori || '').trim();
    if (!c) continue;
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  const sortedCats = Array.from(counts.keys()).sort((a, b) => {
    const diff = counts.get(b) - counts.get(a);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  if (sortedCats.length <= 1) {
    bar.innerHTML = '';
    if (select) select.style.display = 'none';
    if (row) row.style.display = 'none';
    return;
  }

  if (row) row.style.display = 'flex';
  const TOP_LIMIT = 6;
  const topCats = sortedCats.slice(0, TOP_LIMIT);
  const extraCats = sortedCats.slice(TOP_LIMIT);

  bar.innerHTML = [
    `<button type="button" class="chip ${activeKategori === '' ? 'active' : ''}" data-action="filter-kategori" data-kategori="">Semua (${produkList.length})</button>`,
    ...topCats.map((c) => `<button type="button" class="chip ${activeKategori === c ? 'active' : ''}" data-action="filter-kategori" data-kategori="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
  ].join('');

  if (select) {
    if (extraCats.length === 0) {
      select.style.display = 'none';
      select.innerHTML = '';
    } else {
      select.style.display = 'block';
      const extraSelected = extraCats.includes(activeKategori);
      select.classList.toggle('active', extraSelected);
      select.innerHTML = [
        `<option value="">Lainnya (${extraCats.length} kategori)…</option>`,
        ...extraCats.map((c) => `<option value="${escapeHtml(c)}" ${activeKategori === c ? 'selected' : ''}>${escapeHtml(c)} (${counts.get(c)})</option>`)
      ].join('');
    }
  }
}

function bindKasirInputs() {
  const inputSearch = document.getElementById('input-search-produk');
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

  const diskonInput = document.getElementById('input-diskon-nota');
  diskonInput.addEventListener('input', hitungTotal);
  diskonInput.addEventListener('focus', () => diskonInput.select());

  const hideZeroEl = document.getElementById('toggle-hide-zero-stock');
  if (hideZeroEl) {
    hideZeroEl.addEventListener('change', (e) => {
      hideZeroStock = Boolean(e.target.checked);
      try {
        localStorage.setItem('pos_hide_zero_stock', hideZeroStock ? '1' : '0');
      } catch {
        // Abaikan jika storage dibatasi
      }
      selectedResultIndex = -1;
      renderProdukGrid(inputSearch.value.trim().toLowerCase());
    });
  }

  const catSelect = document.getElementById('kasir-category-select');
  if (catSelect) {
    catSelect.addEventListener('change', (e) => {
      activeKategori = e.target.value || '';
      selectedResultIndex = -1;
      renderCategoryChips();
      renderProdukGrid(inputSearch.value.trim().toLowerCase());
    });
  }
}

function setOrderMode(mode) {
  orderMode = mode === 'delivery' ? 'delivery' : 'walkin';
  syncDeliveryUI();
  hitungTotal();
  clearInlineError();
}

function clearDeliveryForm() {
  deliveryForm = createEmptyDeliveryForm();
  syncDeliveryUI();
  hitungTotal();
}

function renderDeliveryStrip() {
  const wrap = document.getElementById('delivery-strip-wrap');
  if (!wrap) return;

  if (orderMode !== 'delivery') {
    wrap.style.display = 'none';
    wrap.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  const hasCustomer = Boolean(String(deliveryForm.nama || '').trim());
  if (!hasCustomer) {
    wrap.innerHTML = `
      <button type="button" class="dlv-strip-empty" data-action="open-delivery-modal">
        <span>+ Pilih / Isi Pelanggan &amp; Ongkir</span>
        <span class="shortcut-hint">F4</span>
      </button>
    `;
    return;
  }

  const parts = [
    escapeHtml(deliveryForm.nama),
    deliveryForm.telepon ? escapeHtml(deliveryForm.telepon) : '',
    deliveryForm.kurir ? escapeHtml(deliveryForm.kurir) : ''
  ].filter(Boolean);

  wrap.innerHTML = `
    <div class="dlv-strip-filled">
      <div class="dlv-strip-info" title="${escapeHtml(deliveryForm.alamat || '')}">
        <div class="dlv-strip-line">${parts.join(' &middot; ')}</div>
        <div class="dlv-strip-subrow">
          <span class="dlv-strip-alamat">${escapeHtml(deliveryForm.alamat || '-')}</span>
          <span class="dlv-ongkir-pill num">Ongkir ${escapeHtml(formatRupiah(deliveryForm.ongkir || 0))}</span>
        </div>
      </div>
      <div class="dlv-strip-actions">
        <button type="button" class="secondary btn-sm" data-action="open-delivery-modal">Ubah</button>
        <button type="button" class="btn-danger dlv-strip-clear" data-action="clear-delivery" title="Hapus data pelanggan">&times;</button>
      </div>
    </div>
  `;
}

function syncDeliveryUI() {
  const isDelivery = orderMode === 'delivery';
  const btnWalkin = document.getElementById('btn-mode-walkin');
  const btnDelivery = document.getElementById('btn-mode-delivery');
  const subWalkin = document.getElementById('kasir-sub-actions-walkin');
  const subDelivery = document.getElementById('kasir-sub-actions-delivery');

  if (btnWalkin) {
    btnWalkin.classList.toggle('active', !isDelivery);
    btnWalkin.setAttribute('aria-selected', String(!isDelivery));
  }
  if (btnDelivery) {
    btnDelivery.classList.toggle('active', isDelivery);
    btnDelivery.setAttribute('aria-selected', String(isDelivery));
  }
  if (subWalkin) subWalkin.style.display = isDelivery ? 'none' : 'grid';
  if (subDelivery) subDelivery.style.display = isDelivery ? 'grid' : 'none';

  renderDeliveryStrip();
}

function openDeliveryModal({ onAfterApply } = {}) {
  if (orderMode !== 'delivery') {
    orderMode = 'delivery';
    syncDeliveryUI();
    hitungTotal();
  }
  openCustomerDeliveryModal(deliveryForm, {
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
      syncDeliveryUI();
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

function getActiveOngkir() {
  if (orderMode !== 'delivery') return 0;
  return Number(deliveryForm.ongkir || 0);
}

function getDiskonNota() {
  const el = document.getElementById('input-diskon-nota');
  const val = el ? readNumericInput(el) : 0;
  return Number.isSafeInteger(val) && val >= 0 ? val : 0;
}

function hitungTotalNetto() {
  const subtotal = keranjang.reduce((sum, it) => sum + it.subtotal, 0);
  const diskon = getDiskonNota();
  const ongkir = getActiveOngkir();
  return hitungTotalTagihan(subtotal, diskon, ongkir);
}

function hitungTotal() {
  const subtotal = keranjang.reduce((sum, it) => sum + it.subtotal, 0);
  const ongkir = getActiveOngkir();
  const totalNetto = hitungTotalTagihan(subtotal, getDiskonNota(), ongkir);

  const subEl = document.getElementById('label-subtotal-barang');
  if (subEl) subEl.textContent = formatRupiah(subtotal);

  const ongkirRow = document.getElementById('row-summary-ongkir');
  const ongkirLabel = document.getElementById('label-summary-ongkir');
  if (ongkirRow && ongkirLabel) {
    if (orderMode === 'delivery' && ongkir > 0) {
      ongkirRow.style.display = 'flex';
      ongkirLabel.textContent = formatRupiah(ongkir);
    } else {
      ongkirRow.style.display = 'none';
    }
  }

  const totalEl = document.getElementById('label-total');
  if (totalEl) totalEl.textContent = formatRupiah(totalNetto);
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
    orderMode,
    deliveryForm,
    diskonNota: getDiskonNota(),
    shiftAktif,
    metodeAktif: metodeBayarAktif,
    onEditDelivery: ({ diskonNota, ongkir }) => {
      const diskonEl = document.getElementById('input-diskon-nota');
      if (diskonEl && Number.isSafeInteger(diskonNota) && diskonNota >= 0) {
        diskonEl.value = diskonNota.toLocaleString('id-ID');
      }
      deliveryForm.ongkir = Number.isSafeInteger(ongkir) && ongkir >= 0 ? ongkir : deliveryForm.ongkir;
      syncDeliveryUI();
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

    let cetakGagal = false;
    let cetakErrMsg = '';
    if (savedSale) {
      try {
        await cetakStruk(savedSale);
      } catch (err) {
        console.error('Cetak gagal:', err);
        cetakGagal = true;
        cetakErrMsg = err.message;
      }
    }

    resetKeranjang();
    showToast(`Tunai pas ${savedSale?.noStruk || ''} tersimpan`, 'success');
    if (cetakGagal) {
      const actions = document.getElementById('after-sale-actions');
      if (actions) actions.style.display = 'block';
      showInlineError(`Transaksi tersimpan, tapi cetak gagal (${cetakErrMsg}). Gunakan Cetak Ulang.`);
    }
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
  const btnExact = document.getElementById('btn-quick-exact-cash');
  const btnPending = document.getElementById('btn-quick-pending-delivery');
  if (btnCheckout) btnCheckout.disabled = flag;
  if (btnExact) btnExact.disabled = flag;
  if (btnPending) btnPending.disabled = flag;
}

async function refreshDeliveryBadge() {
  const badge = document.getElementById('badge-pending-delivery');
  if (!badge) return;
  try {
    const count = await countPendingDelivery();
    if (count > 0) {
      badge.textContent = String(count);
      badge.style.display = 'inline-flex';
    } else {
      badge.textContent = '0';
      badge.style.display = 'none';
    }
  } catch (err) {
    console.warn('Gagal memuat counter delivery:', err);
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
    grid.className = isList ? 'produk-list-wrap' : 'produk-grid';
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

  grid.className = catalogView === 'list' ? 'produk-list-wrap' : 'produk-grid';

  let filtered = produkList;
  if (hideZeroStock) {
    filtered = filtered.filter(p => (p.stok || 0) > 0);
  }
  if (searchQuery) {
    filtered = filtered.filter(p =>
      p.nama.toLowerCase().includes(searchQuery) ||
      (p.barcode && p.barcode.toLowerCase().includes(searchQuery))
    );
  } else if (activeKategori) {
    filtered = filtered.filter(p => (p.kategori || '').trim() === activeKategori);
  }

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="text-gray text-center" style="grid-column:1/-1; padding:2rem;">Tidak ada produk yang cocok</div>';
    return;
  }

  if (catalogView === 'list') {
    const rowsHtml = filtered.slice(0, 120).map(p => {
      const stokCls = p.stok > (p.stokMin || 5) ? 'badge-success' : p.stok > 0 ? 'badge-warning' : 'badge-danger';
      const katText = (p.kategori || '').trim();
      return `
        <tr data-action="produk-row" data-produk-id="${escapeHtml(p.id)}" class="produk-list-row">
          <td class="produk-list-name">
            <div>${escapeHtml(p.nama)}</div>
            ${p.barcode ? `<span class="produk-card-code">${escapeHtml(p.barcode)}</span>` : ''}
          </td>
          <td class="produk-list-cat">${katText ? escapeHtml(katText) : '<span class="text-gray">-</span>'}</td>
          <td class="text-center"><span class="badge ${stokCls}" style="font-size:11px; padding:1px 7px;">${p.stok}</span></td>
          <td class="num text-right produk-list-price">${formatRupiah(p.hargaJual)}</td>
        </tr>
      `;
    }).join('');

    grid.innerHTML = `
      <table class="produk-list-table">
        <thead>
          <tr>
            <th>Nama Produk</th>
            <th style="width:130px;">Kategori</th>
            <th style="text-align:center; width:74px;">Stok</th>
            <th style="text-align:right; width:115px;">Harga</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;
    return;
  }

  grid.innerHTML = filtered.slice(0, 60).map(p => {
    const stokCls = p.stok > (p.stokMin || 5) ? 'badge-success' : p.stok > 0 ? 'badge-warning' : 'badge-danger';
    const metaTag = (p.kategori || '').trim() || (p.barcode || '').trim();
    return `
      <div data-action="produk-row" data-produk-id="${escapeHtml(p.id)}" class="produk-card">
        <div class="produk-card-head">
          <div class="produk-card-name">${escapeHtml(p.nama)}</div>
          ${metaTag ? `<span class="produk-card-code" title="${escapeHtml(metaTag)}">${escapeHtml(metaTag)}</span>` : ''}
        </div>
        <div class="produk-card-foot">
          <span class="badge ${stokCls}" style="font-size:11px; padding:1px 7px;">Stok ${p.stok}</span>
          <div class="produk-card-price">${formatRupiah(p.hargaJual)}</div>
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
  inputSearch.value = '';
  selectedResultIndex = -1;
  renderProdukGrid();
  inputSearch.focus();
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
  const badge = document.getElementById('cart-summary-badge');
  if (!container) return;

  const totalQty = keranjang.reduce((sum, it) => sum + it.qty, 0);
  if (badge) {
    badge.textContent = keranjang.length > 0 ? `${keranjang.length} item · ${totalQty} pcs` : '0 item';
  }

  if (keranjang.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:2.5rem 1rem; color:var(--text-mute); font-size:13px;">Keranjang kosong — scan barcode atau klik produk di katalog</div>';
  } else {
    container.innerHTML = `
      <table class="kasir-cart-table">
        <thead>
          <tr>
            <th>Item</th>
            <th style="text-align:center; width:86px;">Qty</th>
            <th style="text-align:right; width:96px;">Subtotal</th>
            <th style="width:28px;"></th>
          </tr>
        </thead>
        <tbody>
          ${keranjang.map((it, i) => `
            <tr data-cart-row="${i}" class="${i === activeCartIndex ? 'cart-row-active' : ''}">
              <td>
                <button type="button" class="kasir-item-info" data-action="edit-item" data-index="${i}" title="Klik untuk edit qty, harga, atau diskon">
                  <div class="kasir-item-name">${escapeHtml(it.nama)}</div>
                  <div class="kasir-item-meta num">
                    <span>@${formatRupiah(it.hargaJualSnapshot)}</span>
                    ${it.diskonItem > 0 ? `<span class="kasir-item-disc">-${formatRupiah(it.diskonItem)}</span>` : ''}
                  </div>
                </button>
              </td>
              <td style="text-align:center;">
                <div class="stepper">
                  <button type="button" data-action="qty-minus" data-index="${i}" class="stepper-btn">&minus;</button>
                  <span class="stepper-val">${it.qty}</span>
                  <button type="button" data-action="qty-plus" data-index="${i}" class="stepper-btn">+</button>
                </div>
              </td>
              <td data-total-item class="num kasir-item-sub">${formatRupiah(it.subtotal)}</td>
              <td style="text-align:center; padding-left:2px; padding-right:2px;">
                <button type="button" data-action="hapus-item" data-index="${i}" class="btn-danger kasir-item-del" title="Hapus (Delete)">&times;</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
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
  orderMode = 'walkin';
  deliveryForm = createEmptyDeliveryForm();

  const afterSale = document.getElementById('after-sale-actions');
  if (afterSale) afterSale.style.display = 'none';
  const diskonInput = document.getElementById('input-diskon-nota');
  if (diskonInput) diskonInput.value = '0';
  const searchInput = document.getElementById('input-search-produk');
  if (searchInput) {
    searchInput.value = '';
    if (focusSearch) searchInput.focus();
  }
  syncDeliveryUI();
  clearInlineError();
  renderCategoryChips();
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

  // Ctrl+F: Fokus Scan Barcode / Cari Produk (F2 & Ctrl+K sudah terdaftar global di app.js)
  registerShortcut('ctrl+f', guardModal(() => focusElement('#input-search-produk')), { tab: T, allowInInput: true });

  // F3: Toggle Tampilan Katalog (Grid <-> List)
  registerShortcut('f3', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    setCatalogView(catalogView === 'list' ? 'grid' : 'list');
  }), { tab: T, allowInInput: true });

  // F4 / Alt+C: Buka Pop-up Pelanggan & Delivery (otomatis pindah ke mode Delivery)
  registerShortcut('f4', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    openDeliveryModal();
  }), { tab: T, allowInInput: true });
  registerShortcut('alt+c', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    openDeliveryModal();
  }), { tab: T, allowInInput: true });

  // F6: Buka Pop-up Edit Item Terakhir (Qty / Harga / Diskon)
  registerShortcut('f6', guardModal(() => {
    if (keranjang.length === 0) { showInlineError('Keranjang kosong'); return false; }
    openEditItem(keranjang.length - 1);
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

  // F7: Fokus Diskon Nota
  registerShortcut('f7', guardModal(() => focusElement('#input-diskon-nota')), { tab: T, allowInInput: true });

  // Shift+F8: 1-klik Tunai Uang Pas (khusus mode Toko)
  registerShortcut('shift+f8', guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    if (orderMode !== 'walkin') {
      showToast('Uang Pas instan hanya tersedia pada mode Toko', 'info');
      return true;
    }
    bayarTunaiUangPasInstan();
  }), { tab: T, allowInInput: true });

  // F8 / F9 / F12 / Ctrl+Enter: Buka Pop-up Checkout (otomatis fokus input Tunai)
  registerShortcut('f8', guardModal(() => openCheckout()), { tab: T, allowInInput: true });
  registerShortcut('f9', guardModal(() => openCheckout()), { tab: T, allowInInput: true });
  registerShortcut('f12', guardModal(() => openCheckout()), { tab: T, allowInInput: true });
  registerShortcut('ctrl+enter', guardModal(() => openCheckout()), { tab: T, allowInInput: true });

  // F11 / Ctrl+S: Simpan Pending & Invoice (mode Delivery)
  const triggerPendingShortcut = guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    if (orderMode !== 'delivery') {
      showToast('Pindah ke mode Delivery (Ctrl+D) untuk simpan pending', 'info');
      return true;
    }
    simpanPendingDeliveryCepat();
  });
  registerShortcut('f11', triggerPendingShortcut, { tab: T, allowInInput: true });
  registerShortcut('ctrl+s', triggerPendingShortcut, { tab: T, allowInInput: true });

  // Ctrl+D / Alt+D: Toggle Toko / Delivery
  const toggleOrderModeShortcut = guardModal(() => {
    if (!document.getElementById('kasir-root')) return false;
    setOrderMode(orderMode === 'delivery' ? 'walkin' : 'delivery');
  });
  registerShortcut('ctrl+d', toggleOrderModeShortcut, { tab: T, allowInInput: true });
  registerShortcut('alt+d', toggleOrderModeShortcut, { tab: T, allowInInput: true });

  // Ctrl+L / Alt+L: Buka Daftar Delivery / Pending Order
  registerShortcut('ctrl+l', guardModal(() => window.showDeliveryList?.()), { tab: T, allowInInput: true });
  registerShortcut('alt+l', guardModal(() => window.showDeliveryList?.()), { tab: T, allowInInput: true });

  // Ctrl+H / Alt+H: Buka Riwayat Penjualan
  registerShortcut('alt+h', guardModal(() => window.showRiwayatPenjualan()), { tab: T, allowInInput: true });
  registerShortcut('ctrl+h', guardModal(() => window.showRiwayatPenjualan()), { tab: T, allowInInput: true });

  // Ctrl+N / Alt+N / Ctrl+B: Transaksi Baru (Reset)
  registerShortcut('ctrl+n', guardModal(() => resetKeranjang()), { tab: T, allowInInput: true });
  registerShortcut('alt+n', guardModal(() => resetKeranjang()), { tab: T, allowInInput: true });
  registerShortcut('ctrl+b', guardModal(() => resetKeranjang()), { tab: T, allowInInput: true });

  // F10 / Ctrl+P / Alt+R: Cetak / Cetak Ulang Struk Terakhir
  registerShortcut('f10', guardModal(() => cetakUlang()), { tab: T, allowInInput: true });
  registerShortcut('ctrl+p', guardModal(() => cetakUlang()), { tab: T, allowInInput: true });
  registerShortcut('alt+r', guardModal(() => cetakUlang()), { tab: T, allowInInput: true });

  registerShortcut('escape', guardModal(() => {
    const search = document.getElementById('input-search-produk');
    if (document.activeElement === search) return false;
    clearInlineError();
    focusElement('#input-search-produk');
  }), { tab: T });
}

window.initKasirUI = initKasirUI;
