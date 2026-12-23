// UI Kasir — High-contrast retail workspace, keyboard-first, walk-in + Delivery Order
import { cariByBarcode, listProduk } from '../services/productService.js';
import { simpanPenjualan, getPenjualan } from '../services/saleService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { cetakStruk } from '../services/printService.js';
import { cariPelanggan, upsertPelanggan } from '../services/customerService.js';
import { buatPendingDelivery, countPendingDelivery } from '../services/deliveryOrderService.js';
import { getByKey } from '../data/db.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { registerShortcut, focusElement } from './keyboardShortcuts.js';
import {
  validateCheckout,
  hitungKembalianTunai,
  hitungTotalTagihan,
  validateDeliveryInput,
  resolveCheckoutPayments
} from '../core/checkout.js';
import { showInvoiceModal } from './invoice-modal.js';
import { escapeHtml, formatRupiah, showToast } from './utils.js';

const KURIR_OPTIONS = [
  'Kurir Lokal',
  'J&T',
  'JNE',
  'SiCepat',
  'AnterAja',
  'GoSend',
  'GrabExpress',
  'SPX Express'
];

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
let pembayaranList = [];
let shiftAktif = null;
let produkList = [];
let metodeBayarAktif = ['tunai', 'qris'];
let activeKategori = '';
let selectedResultIndex = -1;
let activeCartIndex = -1;
let lastSaleId = null;
let kasirRendered = false;
let paymentInProgress = false;
let tunaiManualDirty = false;
let hideZeroStock = (() => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('pos_hide_zero_stock') === '1';
  } catch {
    return false;
  }
})();

// State Delivery (dipertahankan saat pindah tab & di-reset saat resetKeranjang / ganti shift)
let orderMode = 'walkin'; // 'walkin' | 'delivery'
let deliveryForm = createEmptyDeliveryForm();
let suggestSeq = 0;

async function loadMetodeBayarAktif() {
  const saved = (await getByKey('meta', 'metodeBayarAktif'))?.value;
  const valid = Array.isArray(saved) && saved.length > 0 ? saved : ['tunai', 'qris'];
  metodeBayarAktif = valid.includes('tunai') ? valid : ['tunai', ...valid];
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
    pembayaranList = [];
    lastSaleId = null;
    activeKategori = '';
    orderMode = 'walkin';
    deliveryForm = createEmptyDeliveryForm();
    tunaiManualDirty = false;
    shiftAktif = shiftTerbaru;
  }

  produkList = await listProduk({ aktif: true });
  await loadMetodeBayarAktif();

  if (kasirRendered && document.getElementById('input-search-produk')) {
    bindKasirPanelDelegation();
    rebindNumeric();
    syncDeliveryUI();
    renderMetodeBayarButtons();
    renderCategoryChips();
    renderProdukGrid(document.getElementById('input-search-produk')?.value.trim().toLowerCase() || '');
    renderKeranjang();
    renderPembayaran();
    refreshDeliveryBadge();
    const search = document.getElementById('input-search-produk');
    if (search) search.focus();
  } else {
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
    if (e.target.closest('[data-dlv-suggest-id]')) return; // ditangani mousedown

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const index = btn.dataset.index !== undefined ? parseInt(btn.dataset.index, 10) : null;

    if (action === 'riwayat') window.showRiwayatPenjualan();
    if (action === 'delivery-list') window.showDeliveryList?.();
    if (action === 'mode-walkin') setOrderMode('walkin');
    if (action === 'mode-delivery') setOrderMode('delivery');
    if (action === 'clear-delivery') clearDeliveryForm();
    if (action === 'bayar-tunai') bayarTunai();
    if (action === 'quick-cash') bayarQuickCash(btn.dataset.amount);
    if (action === 'bayar-qris') bayarMetodeSisa('qris');
    if (action === 'bayar-transfer') bayarMetodeSisa('transfer');
    if (action === 'bayar-metode') bayarMetodeSisa(btn.dataset.metode);
    if (action === 'selesai-bayar') selesaiBayar();
    if (action === 'simpan-pending-delivery') simpanPendingDelivery();
    if (action === 'preview-invoice') previewDraftInvoice();
    if (action === 'reset-keranjang') resetKeranjang();
    if (action === 'cetak-ulang') cetakUlang();
    if (action === 'hapus-pembayaran') hapusPembayaran(index);
    if (action === 'hapus-item') hapusItem(index);
    if (action === 'qty-minus') ubahQty(index, -1);
    if (action === 'qty-plus') ubahQty(index, 1);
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

function rebindNumeric() {
  bindNumericInput(document.getElementById('input-diskon-nota'));
  bindNumericInput(document.getElementById('input-tunai'));
  bindNumericInput(document.getElementById('input-dlv-ongkir'));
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
    <div id="kasir-root" class="kasir-layout">
      <style>
        .kasir-right-col.is-delivery {
          overflow-y: auto;
          padding-right: 2px;
        }
        #kasir-cart-zone {
          flex: 1;
          min-height: 0;
        }
        .kasir-right-col.is-delivery #kasir-cart-zone {
          flex: 0 0 auto;
          min-height: 185px;
          max-height: 260px;
        }
        .kasir-right-col.is-delivery #keranjang-content {
          min-height: 72px;
        }
        .kasir-mode-toggle {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 4px;
          padding: 4px;
          background: var(--surface-2);
          border: 1px solid var(--border);
          border-radius: 10px;
          flex-shrink: 0;
        }
        .kasir-mode-btn {
          padding: 7px 10px;
          border: none;
          border-radius: 7px;
          background: transparent;
          color: var(--text-soft);
          font-size: 12.5px;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.12s, color 0.12s;
        }
        .kasir-mode-btn.active {
          background: var(--accent);
          color: #fff;
        }
        .dlv-suggest-box {
          display: none;
          position: absolute;
          top: calc(100% + 2px);
          left: 0;
          right: 0;
          z-index: 50;
          background: var(--surface);
          border: 1px solid var(--border-strong);
          border-radius: 8px;
          box-shadow: var(--shadow-lg);
          max-height: 180px;
          overflow-y: auto;
        }
        .dlv-suggest-item {
          padding: 8px 10px;
          cursor: pointer;
          border-bottom: 1px solid var(--border);
          font-size: 12px;
        }
        .dlv-suggest-item:last-child {
          border-bottom: none;
        }
        .dlv-suggest-item:hover {
          background: var(--accent-soft);
        }
        .dlv-badge-count {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 17px;
          height: 17px;
          padding: 0 5px;
          border-radius: 999px;
          font-size: 10.5px;
          font-weight: 700;
          margin-left: 4px;
          background: var(--warn-soft);
          color: #92400e;
          border: 1px solid #fcd34d;
        }
      </style>

      <!-- KIRI: KATALOG CEPAT -->
      <div class="kasir-col">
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
            <label class="stock-filter-toggle" title="Sembunyikan produk dengan stok 0">
              <input type="checkbox" id="toggle-hide-zero-stock" ${hideZeroStock ? 'checked' : ''}>
              <span>Sembunyikan Stok 0</span>
            </label>
          </div>
          <div style="font-size:11px; color:var(--text-mute); margin-top:7px; display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
            <span><span class="shortcut-hint">F2</span> fokus</span>
            <span><span class="shortcut-hint">Enter</span> tambah</span>
            <span><span class="shortcut-hint">↑↓</span> pilih</span>
            <span><span class="shortcut-hint">Alt+±</span> qty</span>
            <span><span class="shortcut-hint">Alt+D</span> delivery</span>
            <span><span class="shortcut-hint">Esc</span> bersih</span>
          </div>
          <div class="kasir-cat-row" id="kasir-cat-row">
            <div id="kasir-category-chips" class="chip-bar"></div>
            <select id="kasir-category-select" class="cat-more-select" style="display:none;" aria-label="Kategori lainnya"></select>
          </div>
        </div>

        <div id="produk-panel" class="kasir-zone" style="padding:12px; flex:1; overflow-y:auto; min-height:0;">
          <div id="produk-grid" class="produk-grid"></div>
        </div>
      </div>

      <!-- KANAN: TOGGLE + DELIVERY + KERANJANG + PEMBAYARAN -->
      <div id="kasir-right-col" class="kasir-col kasir-right-col">
        <!-- Segmented Toggle: Toko | Delivery -->
        <div class="kasir-mode-toggle" role="tablist" aria-label="Tipe Order">
          <button type="button" role="tab" id="btn-mode-walkin" data-action="mode-walkin" class="kasir-mode-btn active" aria-selected="true">
            Toko
          </button>
          <button type="button" role="tab" id="btn-mode-delivery" data-action="mode-delivery" class="kasir-mode-btn" aria-selected="false">
            Delivery <span class="shortcut-hint" style="margin-left:4px;">Alt+D</span>
          </button>
        </div>

        <!-- Form Pelanggan & Pengiriman (hanya saat Delivery) -->
        <div id="delivery-form-panel" class="kasir-zone" style="display:none; padding:11px 12px; flex-shrink:0;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:7px;">
            <div style="font-size:11px; font-weight:800; color:var(--text-mute); text-transform:uppercase; letter-spacing:0.05em;">
              Pelanggan &amp; Pengiriman
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <span id="dlv-customer-tag" style="display:none; font-size:10px; font-weight:700; padding:2px 6px; border-radius:999px; background:var(--accent-soft); color:var(--accent-text);">Tersimpan</span>
              <button type="button" data-action="clear-delivery" style="background:none; border:none; padding:0; font-size:11px; font-weight:600; color:var(--text-mute); cursor:pointer;">Bersihkan</button>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:6px;">
            <div style="position:relative;">
              <label for="input-dlv-nama" style="font-size:11px; margin-bottom:2px;">Nama Pelanggan</label>
              <input type="text" id="input-dlv-nama" autocomplete="off" placeholder="Cari / isi nama" style="width:100%; padding:6px 8px; font-size:12px;">
              <div id="dlv-suggest-nama" class="dlv-suggest-box"></div>
            </div>
            <div style="position:relative;">
              <label for="input-dlv-telepon" style="font-size:11px; margin-bottom:2px;">No. HP / WA</label>
              <input type="text" id="input-dlv-telepon" autocomplete="off" placeholder="08..." style="width:100%; padding:6px 8px; font-size:12px;">
              <div id="dlv-suggest-telepon" class="dlv-suggest-box"></div>
            </div>
          </div>

          <div style="margin-bottom:6px;">
            <label for="input-dlv-alamat" style="font-size:11px; margin-bottom:2px;">Alamat Pengiriman</label>
            <textarea id="input-dlv-alamat" rows="2" placeholder="Jalan, patokan, kecamatan..." style="width:100%; padding:6px 8px; font-size:12px; resize:vertical;"></textarea>
          </div>

          <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:6px;">
            <div>
              <label for="input-dlv-kurir" style="font-size:11px; margin-bottom:2px;">Kurir / Ekspedisi</label>
              <input type="text" id="input-dlv-kurir" list="dlv-kurir-list" placeholder="Kurir Lokal" style="width:100%; padding:6px 8px; font-size:12px;">
              <datalist id="dlv-kurir-list">
                ${KURIR_OPTIONS.map(k => `<option value="${escapeHtml(k)}"></option>`).join('')}
              </datalist>
            </div>
            <div>
              <label for="input-dlv-catatan" style="font-size:11px; margin-bottom:2px;">Catatan</label>
              <input type="text" id="input-dlv-catatan" placeholder="Opsional" style="width:100%; padding:6px 8px; font-size:12px;">
            </div>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <label for="input-dlv-ongkir" style="font-size:12px; margin:0; color:var(--text-soft); font-weight:600;">Ongkir (Rp)</label>
            <input type="text" inputmode="numeric" id="input-dlv-ongkir" value="0" class="num" style="width:135px; text-align:right; padding:6px 9px; font-size:13px; font-weight:700;">
          </div>
        </div>

        <!-- KERANJANG -->
        <div id="kasir-cart-zone" class="kasir-zone" style="padding:11px 13px; display:flex; flex-direction:column;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:8px; flex-wrap:wrap;">
            <div style="display:flex; align-items:center; gap:6px;">
              <span style="font-size:12px; font-weight:800; color:var(--text-soft); text-transform:uppercase; letter-spacing:0.05em;">Item</span>
              <span id="cart-summary-badge" class="badge badge-neutral">0 item</span>
            </div>
            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
              <button type="button" class="secondary btn-sm" data-action="delivery-list" style="display:inline-flex; align-items:center;" title="Daftar Delivery Order">
                Delivery
                <span id="badge-pending-delivery" class="dlv-badge-count" style="display:none;">0</span>
              </button>
              <button type="button" class="secondary btn-sm" data-action="riwayat" title="Riwayat Transaksi (Alt+H)">
                Riwayat
              </button>
              <button type="button" class="secondary btn-sm" data-action="reset-keranjang" title="Transaksi Baru (Ctrl+B)">
                Bersihkan
              </button>
            </div>
          </div>

          <div id="keranjang-content" style="flex:1; overflow-y:auto; margin-bottom:8px; min-height:0;"></div>

          <div style="border-top:1.5px solid var(--border); padding-top:8px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
              <span style="font-size:12.5px; color:var(--text-soft); font-weight:600;">Diskon Nota <span class="shortcut-hint">F7</span></span>
              <input type="text" id="input-diskon-nota" value="0" class="num" style="width:125px; text-align:right; padding:5px 9px; font-size:13.5px; font-weight:600;">
            </div>
            <div id="row-summary-ongkir" style="display:none; justify-content:space-between; align-items:center; margin-bottom:5px; font-size:12.5px; color:var(--text-soft);">
              <span>Ongkir</span>
              <span id="label-summary-ongkir" class="num" style="font-weight:700;">Rp 0</span>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:baseline; padding:6px 10px; background:var(--accent-soft); border:1px solid var(--accent-border); border-radius:8px;">
              <span style="font-size:12.5px; font-weight:700; color:var(--accent-text);">TOTAL TAGIHAN</span>
              <span id="label-total" class="num" style="font-size:28px; font-weight:800; color:var(--accent-text); letter-spacing:-0.02em;">Rp 0</span>
            </div>
          </div>
        </div>

        <!-- PEMBAYARAN -->
        <div class="kasir-zone" style="padding:11px 13px; flex-shrink:0;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:7px; flex-wrap:wrap;">
            <span style="font-size:11.5px; font-weight:800; color:var(--text-mute); text-transform:uppercase; letter-spacing:0.05em;">Pembayaran</span>
            <div style="font-size:11px; color:var(--text-mute); display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
              <span><span class="shortcut-hint">F8</span> tunai</span>
              <span><span class="shortcut-hint">F9</span> pas</span>
              <span><span class="shortcut-hint">Alt+⌫</span> hapus</span>
            </div>
          </div>

          <div id="payment-error" style="display:none; margin-bottom:8px;" class="inline-error"></div>

          <div style="display:flex; gap:8px; margin-bottom:7px;">
            <div style="flex:1;">
              <input type="text" id="input-tunai" class="num" placeholder="Nominal tunai (F8)" style="width:100%; padding:10px 12px; font-size:16px; font-weight:700; text-align:right; border:2px solid var(--ok); border-radius:8px;">
            </div>
            <button type="button" data-action="bayar-tunai" style="padding:10px 16px; background:var(--ok); color:#fff; border:none; border-radius:8px; cursor:pointer; font-size:13.5px; font-weight:700; white-space:nowrap;">+ Tunai</button>
          </div>

          <div class="quick-cash-grid">
            <button type="button" class="quick-cash-btn" data-action="quick-cash" data-amount="10000">10rb</button>
            <button type="button" class="quick-cash-btn" data-action="quick-cash" data-amount="20000">20rb</button>
            <button type="button" class="quick-cash-btn" data-action="quick-cash" data-amount="50000">50rb</button>
            <button type="button" class="quick-cash-btn" data-action="quick-cash" data-amount="100000">100rb</button>
          </div>

          <div id="metode-nontunai-wrap" style="margin-bottom:8px;"></div>

          <div id="pembayaran-list" style="margin-bottom:8px;"></div>

          <div id="payment-status-bar" class="pay-status pay-status--due" style="display:none;">
            <span>Sisa tagihan</span>
            <span id="label-sisa-tagihan" class="num">Rp 0</span>
          </div>

          <div id="kembalian-info" class="pay-status pay-status--paid" style="display:none;">
            <span id="label-kembalian-title">Kembalian</span>
            <span id="label-kembalian" class="num">Rp 0</span>
          </div>

          <div id="after-sale-actions" style="display:none; margin-bottom:8px;">
            <button type="button" data-action="cetak-ulang" style="width:100%; padding:9px; background:var(--warn); color:#fff; border:none; border-radius:8px; cursor:pointer; font-weight:700; font-size:13px;" title="Cetak Ulang Struk Terakhir (F10 / Alt+R)">
              Cetak Ulang Struk Terakhir <span class="shortcut-hint">F10</span>
            </button>
          </div>

          <div id="delivery-checkout-actions" style="display:none; grid-template-columns:1.35fr 1fr; gap:8px; margin-bottom:8px;">
            <button type="button" data-action="simpan-pending-delivery" id="btn-pending-delivery" style="padding:9px 8px; font-size:12px; font-weight:700; background:var(--warn-soft); color:#92400e; border:1.5px solid #f59e0b; border-radius:8px; cursor:pointer;">
              Simpan Pending &amp; Invoice
            </button>
            <button type="button" data-action="preview-invoice" style="padding:9px 8px; font-size:12px; font-weight:700; background:var(--surface); color:var(--text-soft); border:1.5px solid var(--border-strong); border-radius:8px; cursor:pointer;">
              Preview Invoice
            </button>
          </div>

          <button type="button" data-action="selesai-bayar" id="btn-bayar" class="primary" style="width:100%; padding:13px; font-size:15.5px; font-weight:800; letter-spacing:0.02em;">
            BAYAR <span class="shortcut-hint" style="background:rgba(255,255,255,0.2); color:#fff; border-color:transparent;">Ctrl+Enter</span>
          </button>
        </div>
      </div>
    </div>
  `;

  bindKasirPanelDelegation();
  bindKasirInputs();
  rebindNumeric();
  syncDeliveryUI();
  renderMetodeBayarButtons();
  renderCategoryChips();
  renderProdukGrid();
  renderKeranjang();
  renderPembayaran();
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

function renderMetodeBayarButtons() {
  const wrap = document.getElementById('metode-nontunai-wrap');
  if (!wrap) return;
  const nonTunai = new Set(metodeBayarAktif.filter(m => m !== 'tunai'));
  // Saat mode Delivery, selalu tampilkan opsi Transfer agar kasir mudah terima bayar transfer
  if (orderMode === 'delivery') nonTunai.add('transfer');

  const buttons = [];
  if (nonTunai.has('qris')) {
    buttons.push(`
      <button type="button" data-action="bayar-qris" style="flex:1; padding:9px 8px; font-size:13px; font-weight:700; background:var(--surface); color:var(--accent-text); border:1.5px solid var(--accent); border-radius:8px; cursor:pointer;">
        QRIS <span class="shortcut-hint">Alt+Q</span>
      </button>`);
  }
  if (nonTunai.has('transfer')) {
    buttons.push(`
      <button type="button" data-action="bayar-transfer" style="flex:1; padding:9px 8px; font-size:13px; font-weight:700; background:var(--surface); color:var(--accent-text); border:1.5px solid var(--accent); border-radius:8px; cursor:pointer;">
        Transfer <span class="shortcut-hint">Alt+T</span>
      </button>`);
  }
  if (nonTunai.has('kartu')) {
    buttons.push(`
      <button type="button" data-action="bayar-metode" data-metode="kartu" style="flex:1; padding:9px 8px; font-size:13px; font-weight:600; background:var(--surface-2); color:var(--text); border:1.5px solid var(--border-strong); border-radius:8px; cursor:pointer;">
        Kartu sisa
      </button>`);
  }

  if (buttons.length === 0) {
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML = `<div style="display:flex; gap:7px; flex-wrap:wrap;">${buttons.join('')}</div>`;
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

  const inputTunaiEl = document.getElementById('input-tunai');
  inputTunaiEl.addEventListener('input', () => {
    tunaiManualDirty = inputTunaiEl.value.trim() !== '';
    renderPaymentStatus(hitungTotalNetto());
  });
  inputTunaiEl.addEventListener('focus', () => {
    inputTunaiEl.select();
  });
  inputTunaiEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      bayarTunai();
    }
  });

  document.getElementById('input-diskon-nota').addEventListener('input', hitungTotal);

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

  bindDeliveryFormEvents();
}

function bindDeliveryFormEvents() {
  const inputNama = document.getElementById('input-dlv-nama');
  const inputTelp = document.getElementById('input-dlv-telepon');
  const inputAlamat = document.getElementById('input-dlv-alamat');
  const inputKurir = document.getElementById('input-dlv-kurir');
  const inputCatatan = document.getElementById('input-dlv-catatan');
  const inputOngkir = document.getElementById('input-dlv-ongkir');
  const boxNama = document.getElementById('dlv-suggest-nama');
  const boxTelp = document.getElementById('dlv-suggest-telepon');

  if (!inputNama || !inputTelp) return;

  const hideSuggest = (box) => {
    if (box) {
      box.style.display = 'none';
      box.innerHTML = '';
    }
  };

  const showSuggestFor = async (query, box, otherBox) => {
    hideSuggest(otherBox);
    const seq = ++suggestSeq;
    let results = [];
    try {
      results = await cariPelanggan(query.trim(), 8);
    } catch (err) {
      console.warn('Gagal mencari pelanggan:', err);
      return;
    }
    if (seq !== suggestSeq) return;
    if (!results.length) {
      hideSuggest(box);
      return;
    }

    box._customers = results;
    box.innerHTML = results.map(c => `
      <div class="dlv-suggest-item" data-dlv-suggest-id="${escapeHtml(c.id)}">
        <div style="font-weight:700; color:var(--text);">${escapeHtml(c.nama)}</div>
        <div style="color:var(--text-soft); font-size:11px; margin-top:1px;">
          ${escapeHtml(c.telepon || '-')}${c.alamat ? ` &middot; ${escapeHtml(c.alamat)}` : ''}
        </div>
      </div>
    `).join('');
    box.style.display = 'block';
  };

  const handleSelectSuggest = (box, e) => {
    const item = e.target.closest('[data-dlv-suggest-id]');
    if (!item) return;
    e.preventDefault();
    const id = item.dataset.dlvSuggestId;
    const customer = (box._customers || []).find(c => c.id === id);
    if (!customer) return;

    deliveryForm.customerId = customer.id;
    deliveryForm.nama = customer.nama || '';
    deliveryForm.telepon = customer.telepon || '';
    deliveryForm.alamat = customer.alamat || '';
    deliveryForm.catatan = customer.catatan || deliveryForm.catatan || '';

    syncDeliveryInputs();
    hideSuggest(boxNama);
    hideSuggest(boxTelp);
    clearInlineError();
  };

  boxNama.addEventListener('mousedown', (e) => handleSelectSuggest(boxNama, e));
  boxTelp.addEventListener('mousedown', (e) => handleSelectSuggest(boxTelp, e));

  inputNama.addEventListener('input', () => {
    deliveryForm.nama = inputNama.value;
    if (deliveryForm.customerId) {
      deliveryForm.customerId = null;
      const tag = document.getElementById('dlv-customer-tag');
      if (tag) tag.style.display = 'none';
    }
    showSuggestFor(inputNama.value, boxNama, boxTelp);
  });
  inputNama.addEventListener('focus', () => {
    showSuggestFor(inputNama.value, boxNama, boxTelp);
  });
  inputNama.addEventListener('blur', () => {
    setTimeout(() => hideSuggest(boxNama), 150);
  });
  inputNama.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      hideSuggest(boxNama);
    }
  });

  inputTelp.addEventListener('input', () => {
    deliveryForm.telepon = inputTelp.value;
    showSuggestFor(inputTelp.value, boxTelp, boxNama);
  });
  inputTelp.addEventListener('focus', () => {
    if (inputTelp.value.trim()) {
      showSuggestFor(inputTelp.value, boxTelp, boxNama);
    }
  });
  inputTelp.addEventListener('blur', () => {
    setTimeout(() => hideSuggest(boxTelp), 150);
  });
  inputTelp.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      hideSuggest(boxTelp);
    }
  });

  inputAlamat.addEventListener('input', () => {
    deliveryForm.alamat = inputAlamat.value;
  });
  inputKurir.addEventListener('input', () => {
    deliveryForm.kurir = inputKurir.value;
  });
  inputCatatan.addEventListener('input', () => {
    deliveryForm.catatan = inputCatatan.value;
  });
  inputOngkir.addEventListener('input', () => {
    const val = readNumericInput(inputOngkir);
    deliveryForm.ongkir = Number.isSafeInteger(val) && val >= 0 ? val : 0;
    hitungTotal();
  });
}

function setOrderMode(mode) {
  orderMode = mode === 'delivery' ? 'delivery' : 'walkin';
  syncDeliveryUI();
  renderMetodeBayarButtons();
  hitungTotal();
  clearInlineError();
  if (orderMode === 'delivery') {
    focusElement('#input-dlv-nama', { select: false });
  } else {
    focusElement('#input-search-produk');
  }
}

function clearDeliveryForm() {
  deliveryForm = createEmptyDeliveryForm();
  syncDeliveryInputs();
  hitungTotal();
  focusElement('#input-dlv-nama', { select: false });
}

function syncDeliveryInputs() {
  const inputNama = document.getElementById('input-dlv-nama');
  const inputTelp = document.getElementById('input-dlv-telepon');
  const inputAlamat = document.getElementById('input-dlv-alamat');
  const inputKurir = document.getElementById('input-dlv-kurir');
  const inputCatatan = document.getElementById('input-dlv-catatan');
  const inputOngkir = document.getElementById('input-dlv-ongkir');
  const tag = document.getElementById('dlv-customer-tag');

  if (inputNama) inputNama.value = deliveryForm.nama;
  if (inputTelp) inputTelp.value = deliveryForm.telepon;
  if (inputAlamat) inputAlamat.value = deliveryForm.alamat;
  if (inputKurir) inputKurir.value = deliveryForm.kurir;
  if (inputCatatan) inputCatatan.value = deliveryForm.catatan;
  if (inputOngkir) inputOngkir.value = Number(deliveryForm.ongkir || 0).toLocaleString('id-ID');
  if (tag) tag.style.display = deliveryForm.customerId ? 'inline-block' : 'none';
}

function syncDeliveryUI() {
  const isDelivery = orderMode === 'delivery';
  const btnWalkin = document.getElementById('btn-mode-walkin');
  const btnDelivery = document.getElementById('btn-mode-delivery');
  const formPanel = document.getElementById('delivery-form-panel');
  const rightCol = document.getElementById('kasir-right-col');
  const dlvActions = document.getElementById('delivery-checkout-actions');

  if (btnWalkin) {
    btnWalkin.classList.toggle('active', !isDelivery);
    btnWalkin.setAttribute('aria-selected', String(!isDelivery));
  }
  if (btnDelivery) {
    btnDelivery.classList.toggle('active', isDelivery);
    btnDelivery.setAttribute('aria-selected', String(isDelivery));
  }
  if (formPanel) formPanel.style.display = isDelivery ? 'block' : 'none';
  if (rightCol) rightCol.classList.toggle('is-delivery', isDelivery);
  if (dlvActions) dlvActions.style.display = isDelivery ? 'grid' : 'none';

  syncDeliveryInputs();
}

function getDeliveryPayload() {
  const inputNama = document.getElementById('input-dlv-nama');
  const inputTelp = document.getElementById('input-dlv-telepon');
  const inputAlamat = document.getElementById('input-dlv-alamat');
  const inputKurir = document.getElementById('input-dlv-kurir');
  const inputCatatan = document.getElementById('input-dlv-catatan');

  const nama = (inputNama ? inputNama.value : deliveryForm.nama).trim();
  const telepon = (inputTelp ? inputTelp.value : deliveryForm.telepon).trim();
  const alamat = (inputAlamat ? inputAlamat.value : deliveryForm.alamat).trim();
  const kurir = (inputKurir ? inputKurir.value : deliveryForm.kurir).trim() || 'Kurir Lokal';
  const catatan = (inputCatatan ? inputCatatan.value : deliveryForm.catatan).trim();

  deliveryForm.nama = nama;
  deliveryForm.telepon = telepon;
  deliveryForm.alamat = alamat;
  deliveryForm.kurir = kurir;
  deliveryForm.catatan = catatan;

  return {
    customerId: deliveryForm.customerId || null,
    nama,
    telepon,
    alamat,
    kurir,
    resi: '',
    catatan,
    statusKirim: 'diproses'
  };
}

function getActiveOngkir() {
  if (orderMode !== 'delivery') return 0;
  const inputOngkir = document.getElementById('input-dlv-ongkir');
  if (inputOngkir) {
    const val = readNumericInput(inputOngkir);
    if (Number.isSafeInteger(val) && val >= 0) {
      deliveryForm.ongkir = val;
      return val;
    }
  }
  return Number(deliveryForm.ongkir || 0);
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

function renderProdukGrid(searchQuery = '') {
  const grid = document.getElementById('produk-grid');
  if (!grid) return;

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

  grid.innerHTML = filtered.slice(0, 60).map(p => {
    const stokCls = p.stok > (p.stokMin || 5) ? 'badge-success' : p.stok > 0 ? 'badge-warning' : 'badge-danger';
    return `
      <div data-action="produk-row" data-produk-id="${escapeHtml(p.id)}" class="produk-card">
        <div class="produk-card-head">
          <div class="produk-card-name">${escapeHtml(p.nama)}</div>
          ${p.barcode ? `<span class="produk-card-code">${escapeHtml(p.barcode)}</span>` : ''}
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

function renderKeranjang() {
  const container = document.getElementById('keranjang-content');
  const badge = document.getElementById('cart-summary-badge');
  if (!container) return;

  const totalQty = keranjang.reduce((sum, it) => sum + it.qty, 0);
  if (badge) {
    badge.textContent = keranjang.length > 0 ? `${keranjang.length} item · ${totalQty} pcs` : '0 item';
  }

  if (keranjang.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:2rem 1rem; color:var(--text-mute); font-size:13px;">Keranjang kosong — scan barcode atau klik produk di kiri</div>';
  } else {
    container.innerHTML = `
      <table style="width:100%; border-collapse:collapse; font-size:13px; margin-top:0; background:transparent;">
        <thead>
          <tr>
            <th style="padding:6px 4px; background:var(--surface);">Item</th>
            <th style="padding:6px 4px; text-align:center; width:88px; background:var(--surface);">Qty</th>
            <th style="padding:6px 4px; text-align:right; width:98px; background:var(--surface);">Subtotal</th>
            <th style="padding:6px 2px; width:30px; background:var(--surface);"></th>
          </tr>
        </thead>
        <tbody>
          ${keranjang.map((it, i) => `
            <tr data-cart-row="${i}" class="${i === activeCartIndex ? 'cart-row-active' : ''}">
              <td style="padding:7px 4px;">
                <div style="font-weight:600; color:var(--text); margin-bottom:3px; font-size:13px; line-height:1.25;">${escapeHtml(it.nama)}</div>
                <input type="text" inputmode="numeric" data-harga-index="${i}" value="${it.hargaJualSnapshot.toLocaleString('id-ID')}" aria-label="Harga ${escapeHtml(it.nama)}" class="num" style="width:105px; padding:3px 7px; text-align:right; font-size:12px; color:var(--text-soft);">
              </td>
              <td style="padding:7px 4px; text-align:center;">
                <div class="stepper">
                  <button type="button" data-action="qty-minus" data-index="${i}" class="stepper-btn">−</button>
                  <span class="stepper-val">${it.qty}</span>
                  <button type="button" data-action="qty-plus" data-index="${i}" class="stepper-btn">+</button>
                </div>
              </td>
              <td data-total-item class="num" style="padding:7px 4px; text-align:right; font-weight:700; color:var(--accent-text); font-size:13.5px;">${formatRupiah(it.subtotal)}</td>
              <td style="padding:7px 2px; text-align:center;">
                <button type="button" data-action="hapus-item" data-index="${i}" class="btn-danger" style="width:24px; height:24px; padding:0; border-radius:6px; cursor:pointer; font-weight:700; font-size:14px; line-height:1;" title="Hapus (Delete)">×</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  container.querySelectorAll('[data-harga-index]').forEach(input => {
    bindNumericInput(input);
    const applyHarga = () => {
      const index = Number(input.dataset.hargaIndex);
      const harga = readNumericInput(input);
      if (!Number.isSafeInteger(harga) || harga < 0) return;
      const item = keranjang[index];
      if (!item) return;
      item.hargaJualSnapshot = harga;
      item.subtotal = item.qty * harga - item.diskonItem;
      const totalCell = input.closest('tr').querySelector('[data-total-item]');
      if (totalCell) totalCell.textContent = formatRupiah(item.subtotal);
      hitungTotal();
    };
    input.addEventListener('input', applyHarga);
    input.addEventListener('focus', () => { setActiveCartRow(Number(input.dataset.hargaIndex)); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyHarga();
        const row = input.closest('tr');
        row.querySelector('[data-action="qty-plus"]')?.focus();
      }
    });
  });

  hitungTotal();
}

function setActiveCartRow(i) {
  activeCartIndex = i;
  document.querySelectorAll('[data-cart-row]').forEach(r =>
    r.classList.toggle('cart-row-active', Number(r.dataset.cartRow) === i)
  );
}

function showInlineError(msg, where = 'payment') {
  clearInlineError();
  if (where === 'payment') {
    const el = document.getElementById('payment-error');
    if (el) {
      el.textContent = msg;
      el.style.display = 'block';
    }
  } else {
    const grid = document.getElementById('produk-grid');
    if (grid) {
      const warn = document.createElement('div');
      warn.id = 'search-error';
      warn.className = 'inline-error';
      warn.style.gridColumn = '1 / -1';
      warn.textContent = msg;
      grid.prepend(warn);
    }
  }
}

function clearInlineError() {
  const p = document.getElementById('payment-error');
  if (p) { p.style.display = 'none'; p.textContent = ''; }
  document.getElementById('search-error')?.remove();
}

function bayarTunai() {
  const inputTunai = document.getElementById('input-tunai');
  const nominal = readNumericInput(inputTunai);

  if (!Number.isSafeInteger(nominal) || nominal <= 0) {
    showInlineError('Isi nominal tunai');
    focusElement('#input-tunai');
    return;
  }

  const totalNetto = hitungTotalNetto();
  if (totalNetto <= 0) {
    showInlineError('Keranjang kosong atau total 0');
    focusElement('#input-search-produk');
    return;
  }

  pembayaranList.push({ metode: 'tunai', jumlah: nominal });
  tunaiManualDirty = false;
  clearInlineError();
  inputTunai.focus();
  renderPembayaran();
}

function bayarQuickCash(amountAttr) {
  const totalNetto = hitungTotalNetto();
  if (keranjang.length === 0 || totalNetto <= 0) {
    showInlineError('Keranjang kosong atau total 0');
    focusElement('#input-search-produk');
    return;
  }
  const inputTunai = document.getElementById('input-tunai');
  if (!inputTunai) return;

  const dibayar = pembayaranList.reduce((s, p) => s + p.jumlah, 0);
  const sisa = Math.max(0, totalNetto - dibayar);
  let nominal = 0;
  if (amountAttr === 'exact') {
    if (sisa <= 0) {
      showInlineError('Tagihan sudah lunas');
      return;
    }
    nominal = sisa;
    tunaiManualDirty = pembayaranList.length > 0;
  } else {
    nominal = Number(amountAttr);
    if (!Number.isSafeInteger(nominal) || nominal <= 0) return;
    tunaiManualDirty = true;
  }

  inputTunai.value = nominal.toLocaleString('id-ID');
  clearInlineError();
  renderPaymentStatus(totalNetto);
}

function bayarMetodeSisa(metode) {
  if (!['qris', 'transfer', 'kartu'].includes(metode)) return;
  const allowTransferInDelivery = metode === 'transfer' && orderMode === 'delivery';
  if (!allowTransferInDelivery && !metodeBayarAktif.includes(metode)) return;
  const totalNetto = hitungTotalNetto();
  if (totalNetto <= 0) {
    showInlineError('Keranjang kosong atau total 0');
    return;
  }
  const sisa = totalNetto - pembayaranList.reduce((s, p) => s + p.jumlah, 0);
  if (sisa <= 0) {
    showInlineError('Sudah lunas');
    return;
  }
  pembayaranList.push({ metode, jumlah: sisa });
  tunaiManualDirty = false;
  clearInlineError();
  renderPembayaran();
}

function hapusPembayaran(index) {
  pembayaranList.splice(index, 1);
  tunaiManualDirty = false;
  renderPembayaran();
}

function renderPembayaran() {
  const container = document.getElementById('pembayaran-list');
  if (!container) return;

  if (pembayaranList.length > 0) {
    container.innerHTML = `
      <div style="background:var(--surface-2); padding:6px 10px; border-radius:8px; border:1px solid var(--border);">
        ${pembayaranList.map((p, i) => `
          <div style="display:flex; justify-content:space-between; align-items:center; padding:3px 0;">
            <span style="font-weight:600; color:var(--text-soft); font-size:13px;">${escapeHtml(capitalize(p.metode))}</span>
            <span class="num" style="font-weight:700; color:var(--text); font-size:13px;">${formatRupiah(p.jumlah)}</span>
            <button type="button" data-action="hapus-pembayaran" data-index="${i}" class="btn-danger" style="padding:2px 7px; border-radius:5px; cursor:pointer; font-weight:700; font-size:12px;">×</button>
          </div>
        `).join('')}
      </div>
    `;
  } else {
    container.innerHTML = '';
  }

  hitungTotal();
}

function syncAutoTunaiInput(totalNetto) {
  const inputTunai = document.getElementById('input-tunai');
  if (!inputTunai) return;
  const dibayar = pembayaranList.reduce((sum, p) => sum + p.jumlah, 0);
  const sisa = Math.max(0, totalNetto - dibayar);

  if (keranjang.length === 0 || sisa <= 0) {
    inputTunai.value = '';
    tunaiManualDirty = false;
    return;
  }
  if (pembayaranList.length > 0) {
    if (!tunaiManualDirty) inputTunai.value = '';
    return;
  }
  if (!tunaiManualDirty) {
    inputTunai.value = sisa.toLocaleString('id-ID');
  }
}

function renderPaymentStatus(totalNetto) {
  const statusBar = document.getElementById('payment-status-bar');
  const sisaEl = document.getElementById('label-sisa-tagihan');
  const kembalianInfo = document.getElementById('kembalian-info');
  const kembalianTitle = document.getElementById('label-kembalian-title');
  const kembalianEl = document.getElementById('label-kembalian');
  if (!statusBar || !kembalianInfo) return;

  if (keranjang.length === 0 || totalNetto <= 0) {
    statusBar.style.display = 'none';
    kembalianInfo.style.display = 'none';
    return;
  }

  const pendingCash = readNumericInput(document.getElementById('input-tunai'));
  const effectivePayments = resolveCheckoutPayments(pembayaranList, pendingCash, totalNetto);
  const dibayar = effectivePayments.reduce((sum, p) => sum + p.jumlah, 0);
  if (dibayar < totalNetto) {
    statusBar.style.display = 'flex';
    if (sisaEl) sisaEl.textContent = formatRupiah(totalNetto - dibayar);
    kembalianInfo.style.display = 'none';
  } else {
    statusBar.style.display = 'none';
    const kembalian = hitungKembalianTunai(effectivePayments, totalNetto);
    kembalianInfo.style.display = 'flex';
    if (kembalian > 0) {
      if (kembalianTitle) kembalianTitle.textContent = 'Kembalian';
      if (kembalianEl) kembalianEl.textContent = formatRupiah(kembalian);
    } else if (pembayaranList.length === 0) {
      if (kembalianTitle) kembalianTitle.textContent = 'Tunai Uang Pas';
      if (kembalianEl) kembalianEl.textContent = 'Siap BAYAR';
    } else {
      if (kembalianTitle) kembalianTitle.textContent = 'Pembayaran Lunas';
      if (kembalianEl) kembalianEl.textContent = 'Rp 0';
    }
  }
}

function hitungTotalNetto() {
  const subtotal = keranjang.reduce((sum, it) => sum + it.subtotal, 0);
  const diskonEl = document.getElementById('input-diskon-nota');
  const diskon = diskonEl ? readNumericInput(diskonEl) || 0 : 0;
  const ongkir = getActiveOngkir();
  return hitungTotalTagihan(subtotal, diskon, ongkir);
}

function hitungTotal() {
  const ongkirRow = document.getElementById('row-summary-ongkir');
  const ongkirLabel = document.getElementById('label-summary-ongkir');
  const ongkir = getActiveOngkir();
  if (ongkirRow && ongkirLabel) {
    if (orderMode === 'delivery' && ongkir > 0) {
      ongkirRow.style.display = 'flex';
      ongkirLabel.textContent = formatRupiah(ongkir);
    } else {
      ongkirRow.style.display = 'none';
    }
  }
  const totalNetto = hitungTotalNetto();
  const el = document.getElementById('label-total');
  if (el) el.textContent = formatRupiah(totalNetto);
  syncAutoTunaiInput(totalNetto);
  renderPaymentStatus(totalNetto);
}

function focusDeliveryFieldByReason(reason) {
  if (reason === 'alamat-kosong') focusElement('#input-dlv-alamat', { select: false });
  else if (reason === 'ongkir-invalid') focusElement('#input-dlv-ongkir', { select: true });
  else focusElement('#input-dlv-nama', { select: false });
}

async function previewDraftInvoice() {
  if (keranjang.length === 0) {
    showInlineError('Keranjang kosong');
    focusElement('#input-search-produk');
    return;
  }

  const ongkir = getActiveOngkir();
  const delivery = getDeliveryPayload();
  const dv = validateDeliveryInput({ ...delivery, ongkir });
  if (!dv.ok) {
    showInlineError(dv.message || 'Data pelanggan belum lengkap');
    focusDeliveryFieldByReason(dv.reason);
    return;
  }

  const diskonEl = document.getElementById('input-diskon-nota');
  const diskonNota = diskonEl ? readNumericInput(diskonEl) || 0 : 0;
  const subtotal = keranjang.reduce((sum, it) => sum + it.subtotal, 0);
  const totalNetto = hitungTotalTagihan(subtotal, diskonNota, ongkir);

  const draft = {
    noOrder: 'DRAFT',
    tanggal: Date.now(),
    tipeOrder: 'delivery',
    statusBayar: 'belum_bayar',
    items: keranjang.map(it => ({ ...it })),
    totalBruto: subtotal,
    diskonNota,
    ongkir,
    totalNetto,
    pembayaran: pembayaranList.map(p => ({ ...p })),
    delivery,
    kasir: shiftAktif?.kasir || ''
  };

  clearInlineError();
  await showInvoiceModal(draft);
}

async function simpanPendingDelivery() {
  if (paymentInProgress) return;
  if (keranjang.length === 0) {
    showInlineError('Keranjang kosong');
    focusElement('#input-search-produk');
    return;
  }

  const ongkir = getActiveOngkir();
  const delivery = getDeliveryPayload();
  const dv = validateDeliveryInput({ ...delivery, ongkir });
  if (!dv.ok) {
    showInlineError(dv.message || 'Data pelanggan belum lengkap');
    focusDeliveryFieldByReason(dv.reason);
    return;
  }

  const diskonEl = document.getElementById('input-diskon-nota');
  const diskonNota = diskonEl ? readNumericInput(diskonEl) || 0 : 0;

  paymentInProgress = true;
  setActionButtonsDisabled(true);
  try {
    const order = await buatPendingDelivery({
      items: keranjang.map(it => ({ ...it })),
      diskonNota,
      ongkir,
      delivery,
      kasir: shiftAktif.kasir
    });

    resetKeranjang();
    await refreshDeliveryBadge();
    showToast(`Delivery order ${order?.noOrder || ''} disimpan pending`, 'success');
    await showInvoiceModal(order);
  } catch (err) {
    showInlineError('Gagal simpan pending: ' + err.message);
  } finally {
    paymentInProgress = false;
    setActionButtonsDisabled(false);
  }
}

async function selesaiBayar() {
  if (paymentInProgress) return;

  const isDelivery = orderMode === 'delivery';
  const diskonEl = document.getElementById('input-diskon-nota');
  const diskonNota = diskonEl ? readNumericInput(diskonEl) || 0 : 0;
  const ongkir = getActiveOngkir();
  const total = hitungTotalNetto();
  const pendingCash = readNumericInput(document.getElementById('input-tunai'));
  const effectivePayments = resolveCheckoutPayments(pembayaranList, pendingCash, total);

  if (keranjang.length === 0) {
    showInlineError('Keranjang kosong');
    focusElement('#input-search-produk');
    return;
  }

  let deliveryPayload = null;
  if (isDelivery) {
    deliveryPayload = getDeliveryPayload();
    const dv = validateDeliveryInput({ ...deliveryPayload, ongkir });
    if (!dv.ok) {
      showInlineError(dv.message || 'Data pelanggan belum lengkap');
      focusDeliveryFieldByReason(dv.reason);
      return;
    }
  }

  const v = validateCheckout(keranjang, effectivePayments, total);
  if (!v.ok) {
    if (v.reason === 'keranjang-kosong') { showInlineError('Keranjang kosong'); focusElement('#input-search-produk'); }
    else if (v.reason === 'belum-bayar') { showInlineError('Belum ada pembayaran — isi tunai, QRIS, atau Transfer'); focusElement('#input-tunai'); }
    else if (v.reason === 'kurang-bayar') { showInlineError(`Kurang bayar ${formatRupiah(v.kurang)}`); focusElement('#input-tunai'); }
    return;
  }

  paymentInProgress = true;
  setActionButtonsDisabled(true);
  try {
    let deliveryToSave = null;
    if (isDelivery) {
      const customer = await upsertPelanggan({
        id: deliveryPayload.customerId || undefined,
        nama: deliveryPayload.nama,
        telepon: deliveryPayload.telepon,
        alamat: deliveryPayload.alamat,
        catatan: deliveryPayload.catatan
      });
      deliveryToSave = {
        customerId: customer.id,
        nama: customer.nama,
        telepon: customer.telepon,
        alamat: customer.alamat,
        kurir: deliveryPayload.kurir,
        resi: '',
        catatan: deliveryPayload.catatan,
        statusKirim: 'diproses'
      };
    }

    const savedSale = await simpanPenjualan({
      shiftId: shiftAktif.id,
      items: keranjang,
      diskonNota,
      ongkir: isDelivery ? ongkir : 0,
      tipeOrder: isDelivery ? 'delivery' : 'walkin',
      delivery: deliveryToSave,
      pembayaran: effectivePayments,
      kasir: shiftAktif.kasir
    });

    lastSaleId = savedSale?.id || null;
    produkList = await listProduk({ aktif: true });

    if (isDelivery) {
      resetKeranjang();
      await refreshDeliveryBadge();
      showToast(`Transaksi delivery ${savedSale?.noStruk || ''} tersimpan`, 'success');
      if (savedSale) {
        await showInvoiceModal(savedSale, { onCetakStruk: () => cetakStruk(savedSale) });
      }
      return;
    }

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
    showToast(`Transaksi ${savedSale?.noStruk || ''} tersimpan`, 'success');
    if (cetakGagal) {
      const actions = document.getElementById('after-sale-actions');
      if (actions) actions.style.display = 'block';
      showInlineError(`Transaksi tersimpan, tapi cetak gagal (${cetakErrMsg}). Gunakan Cetak Ulang.`);
    }
  } catch (err) {
    showInlineError('Gagal simpan: ' + err.message);
  } finally {
    paymentInProgress = false;
    setActionButtonsDisabled(false);
  }
}

function setActionButtonsDisabled(v) {
  const btn = document.getElementById('btn-bayar');
  if (btn) { btn.disabled = v; }
  const btnPending = document.getElementById('btn-pending-delivery');
  if (btnPending) { btnPending.disabled = v; }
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

function resetKeranjang() {
  keranjang = [];
  pembayaranList = [];
  tunaiManualDirty = false;
  activeCartIndex = -1;
  selectedResultIndex = -1;
  orderMode = 'walkin';
  deliveryForm = createEmptyDeliveryForm();

  const afterSale = document.getElementById('after-sale-actions');
  if (afterSale) afterSale.style.display = 'none';
  const diskonInput = document.getElementById('input-diskon-nota');
  if (diskonInput) diskonInput.value = '0';
  const tunaiInput = document.getElementById('input-tunai');
  if (tunaiInput) tunaiInput.value = '';
  const searchInput = document.getElementById('input-search-produk');
  if (searchInput) {
    searchInput.value = '';
    searchInput.focus();
  }
  syncDeliveryUI();
  renderMetodeBayarButtons();
  clearInlineError();
  renderCategoryChips();
  renderProdukGrid();
  renderKeranjang();
  renderPembayaran();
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

  const editLastPrice = () => {
    if (keranjang.length === 0) { showInlineError('Keranjang kosong'); return false; }
    const i = Math.max(0, keranjang.length - 1);
    setActiveCartRow(i);
    focusElement(`[data-harga-index="${i}"]`);
  };
  registerShortcut('f4', editLastPrice, { tab: T, allowInInput: true });
  registerShortcut('f6', editLastPrice, { tab: T, allowInInput: true });

  const decQty = () => {
    const i = getTargetCartIndex();
    if (i >= 0) ubahQty(i, -1);
  };
  const incQty = () => {
    const i = getTargetCartIndex();
    if (i >= 0) ubahQty(i, 1);
  };
  registerShortcut('alt+-', decQty, { tab: T, allowInInput: true });
  registerShortcut('alt+=', incQty, { tab: T, allowInInput: true });
  registerShortcut('alt++', incQty, { tab: T, allowInInput: true });
  registerShortcut('-', decQty, { tab: T });
  registerShortcut('+', incQty, { tab: T });
  registerShortcut('=', incQty, { tab: T });
  registerShortcut('alt+arrowleft', decQty, { tab: T, allowInInput: true });
  registerShortcut('alt+arrowright', incQty, { tab: T, allowInInput: true });

  registerShortcut('delete', () => {
    const i = getTargetCartIndex();
    if (i >= 0 && keranjang[i]) hapusItem(i);
  }, { tab: T });

  registerShortcut('f7', () => focusElement('#input-diskon-nota'), { tab: T, allowInInput: true });
  registerShortcut('f8', () => focusElement('#input-tunai'), { tab: T, allowInInput: true });

  registerShortcut('f9', () => bayarQuickCash('exact'), { tab: T, allowInInput: true });
  registerShortcut('alt+p', () => bayarQuickCash('exact'), { tab: T, allowInInput: true });

  registerShortcut('alt+q', () => bayarMetodeSisa('qris'), { tab: T, allowInInput: true });
  registerShortcut('alt+t', () => bayarMetodeSisa('transfer'), { tab: T, allowInInput: true });
  registerShortcut('alt+d', () => {
    if (!document.getElementById('kasir-root')) return false;
    setOrderMode(orderMode === 'delivery' ? 'walkin' : 'delivery');
  }, { tab: T, allowInInput: true });

  registerShortcut('alt+backspace', () => {
    if (pembayaranList.length > 0) hapusPembayaran(pembayaranList.length - 1);
  }, { tab: T, allowInInput: true });

  registerShortcut('ctrl+enter', () => selesaiBayar(), { tab: T, allowInInput: true });

  registerShortcut('ctrl+b', () => resetKeranjang(), { tab: T, allowInInput: true });

  registerShortcut('alt+h', () => window.showRiwayatPenjualan(), { tab: T, allowInInput: true });
  registerShortcut('ctrl+h', () => window.showRiwayatPenjualan(), { tab: T, allowInInput: true });

  registerShortcut('f10', () => cetakUlang(), { tab: T, allowInInput: true });
  registerShortcut('alt+r', () => cetakUlang(), { tab: T, allowInInput: true });

  registerShortcut('escape', () => {
    const search = document.getElementById('input-search-produk');
    if (document.activeElement === search) return false;
    clearInlineError();
    focusElement('#input-search-produk');
  }, { tab: T });
}

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

window.initKasirUI = initKasirUI;
