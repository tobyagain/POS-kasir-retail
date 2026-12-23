// UI Kasir — Soft Slate + Teal, keyboard shortcuts, walk-in + Delivery Order
import { cariByBarcode, listProduk } from '../services/productService.js';
import { simpanPenjualan, listPenjualan, getPenjualan } from '../services/saleService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { cetakStruk } from '../services/printService.js';
import { cariPelanggan, upsertPelanggan } from '../services/customerService.js';
import { buatPendingDelivery, countPendingDelivery } from '../services/deliveryOrderService.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { registerShortcut, focusElement } from './keyboardShortcuts.js';
import {
  validateCheckout,
  hitungKembalianTunai,
  hitungTotalTagihan,
  validateDeliveryInput
} from '../core/checkout.js';
import { showInvoiceModal } from './invoice-modal.js';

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
let selectedResultIndex = -1;
let activeCartIndex = -1;
let lastSaleId = null;
let kasirRendered = false;
let paymentInProgress = false;

// State Delivery (dipertahankan saat pindah tab & di-reset saat resetKeranjang)
let orderMode = 'walkin'; // 'walkin' | 'delivery'
let deliveryForm = createEmptyDeliveryForm();
let suggestSeq = 0;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
    orderMode = 'walkin';
    deliveryForm = createEmptyDeliveryForm();
    shiftAktif = shiftTerbaru;
  }

  produkList = await listProduk({ aktif: true });

  if (kasirRendered && document.getElementById('input-search-produk')) {
    rebindNumeric();
    syncDeliveryUI();
    renderProdukGrid();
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

function rebindNumeric() {
  bindNumericInput(document.getElementById('input-diskon-nota'));
  bindNumericInput(document.getElementById('input-tunai'));
  bindNumericInput(document.getElementById('input-dlv-ongkir'));
}

function renderGuardShift() {
  const container = document.querySelector('[data-panel="kasir"]');
  container.innerHTML = `
    <div style="max-width:480px; margin:3rem auto; text-align:center; padding:2rem; background:var(--danger-soft); border:1px solid #fca5a5; border-radius:var(--radius);">
      <h2 class="text-red">Tidak Ada Shift Terbuka</h2>
      <p class="mt-1 text-gray">Buka shift dulu di tab <strong>Shift</strong> sebelum jualan.</p>
      <button class="primary mt-2" id="btn-goto-shift">Ke Tab Shift</button>
    </div>
  `;
  container.querySelector('#btn-goto-shift').onclick = () =>
    document.querySelector('[data-tab="shift"]').click();
}

async function renderKasir() {
  const container = document.querySelector('[data-panel="kasir"]');
  container.innerHTML = `
    <div id="kasir-root" style="height:calc(100vh - 110px);">
      <style>
        .produk-row-active {
          border-color: var(--accent) !important;
          background: var(--accent-soft) !important;
        }
        .cart-row-active {
          outline: 2px solid var(--accent);
          outline-offset: -2px;
        }
        .inline-error {
          background: var(--danger-soft); border: 1px solid #fca5a5; color: var(--danger);
          padding: 8px 10px; border-radius: 8px; font-size: 12px; font-weight: 600;
        }
        .kasir-zone {
          background: var(--surface);
          border: 1px solid var(--border);
          border-radius: var(--radius);
          box-shadow: var(--shadow);
        }
        .produk-row {
          padding: 10px 12px;
          border: 1.5px solid var(--border);
          border-radius: 8px;
          cursor: pointer;
          background: var(--surface);
          transition: border-color 0.12s, background 0.12s;
          margin-bottom: 6px;
        }
        .produk-row:hover {
          border-color: var(--accent);
          background: var(--accent-soft);
        }
        .kasir-right-col {
          display: flex;
          flex-direction: column;
          gap: 10px;
          min-height: 0;
        }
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
          min-height: 190px;
          max-height: 270px;
        }
        #keranjang-content {
          min-height: 0;
        }
        .kasir-right-col.is-delivery #keranjang-content {
          min-height: 70px;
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
          padding: 8px 10px;
          border: none;
          border-radius: 7px;
          background: transparent;
          color: var(--text-soft);
          font-size: 13px;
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
          min-width: 18px;
          height: 18px;
          padding: 0 5px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 700;
          margin-left: 6px;
          background: var(--warn-soft);
          color: #92400e;
          border: 1px solid #fcd34d;
        }
      </style>

      <div style="display:grid; grid-template-columns:1fr 410px; gap:12px; height:100%; padding:0;">

        <!-- KIRI: PRODUK -->
        <div style="display:flex; flex-direction:column; gap:10px; min-height:0;">

          <!-- Search bar -->
          <div class="kasir-zone" style="padding:12px;">
            <input
              type="text"
              id="input-search-produk"
              placeholder="Scan barcode atau ketik nama produk..."
              style="width:100%; padding:14px 16px; font-size:17px; border:2px solid var(--accent); border-radius:8px; font-weight:500;"
              autofocus>
            <div style="font-size:11px; color:var(--text-mute); margin-top:8px; display:flex; gap:12px; flex-wrap:wrap;">
              <span><span class="shortcut-hint">Ctrl+K</span> fokus</span>
              <span><span class="shortcut-hint">Enter</span> tambah</span>
              <span><span class="shortcut-hint">&uarr;&darr;</span> pilih</span>
              <span><span class="shortcut-hint">Esc</span> bersih</span>
              <span><span class="shortcut-hint">Alt+D</span> Delivery</span>
            </div>
          </div>

          <!-- Grid Produk -->
          <div id="produk-panel" class="kasir-zone" style="padding:12px; flex:1; overflow-y:auto; min-height:0;">
            <div id="produk-grid" style="display:grid; grid-template-columns:1fr; gap:0;"></div>
          </div>

          <!-- Info Shift -->
          <div class="kasir-zone" style="padding:10px 14px; font-size:12px; display:flex; justify-content:space-between; align-items:center; gap:8px; color:var(--text-soft);">
            <span>Shift: <strong style="color:var(--text);">${escapeHtml(shiftAktif.kasir)}</strong></span>
            <div style="display:flex; align-items:center; gap:8px;">
              <button type="button" class="secondary" data-action="delivery-list" style="padding:6px 12px; font-size:12px; display:inline-flex; align-items:center;">
                Delivery
                <span id="badge-pending-delivery" class="dlv-badge-count" style="display:none;">0</span>
              </button>
              <button type="button" class="secondary" data-action="riwayat" style="padding:6px 12px; font-size:12px;">
                Riwayat <span class="shortcut-hint">Ctrl+H</span>
              </button>
            </div>
          </div>
        </div>

        <!-- KANAN: TOGGLE + DELIVERY + KERANJANG + PEMBAYARAN -->
        <div id="kasir-right-col" class="kasir-right-col">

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
          <div id="delivery-form-panel" class="kasir-zone" style="display:none; padding:12px; flex-shrink:0;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <div style="font-size:11px; font-weight:700; color:var(--text-mute); text-transform:uppercase; letter-spacing:0.05em;">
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
                <input type="text" id="input-dlv-nama" autocomplete="off" placeholder="Cari / isi nama" style="width:100%; padding:7px 9px; font-size:12px;">
                <div id="dlv-suggest-nama" class="dlv-suggest-box"></div>
              </div>
              <div style="position:relative;">
                <label for="input-dlv-telepon" style="font-size:11px; margin-bottom:2px;">No. HP / WA</label>
                <input type="text" id="input-dlv-telepon" autocomplete="off" placeholder="08..." style="width:100%; padding:7px 9px; font-size:12px;">
                <div id="dlv-suggest-telepon" class="dlv-suggest-box"></div>
              </div>
            </div>

            <div style="margin-bottom:6px;">
              <label for="input-dlv-alamat" style="font-size:11px; margin-bottom:2px;">Alamat Pengiriman</label>
              <textarea id="input-dlv-alamat" rows="2" placeholder="Jalan, patokan, kecamatan..." style="width:100%; padding:6px 9px; font-size:12px; resize:vertical;"></textarea>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:6px;">
              <div>
                <label for="input-dlv-kurir" style="font-size:11px; margin-bottom:2px;">Kurir / Ekspedisi</label>
                <input type="text" id="input-dlv-kurir" list="dlv-kurir-list" placeholder="Kurir Lokal" style="width:100%; padding:7px 9px; font-size:12px;">
                <datalist id="dlv-kurir-list">
                  ${KURIR_OPTIONS.map(k => `<option value="${escapeHtml(k)}"></option>`).join('')}
                </datalist>
              </div>
              <div>
                <label for="input-dlv-catatan" style="font-size:11px; margin-bottom:2px;">Catatan</label>
                <input type="text" id="input-dlv-catatan" placeholder="Opsional" style="width:100%; padding:7px 9px; font-size:12px;">
              </div>
            </div>

            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <label for="input-dlv-ongkir" style="font-size:12px; margin:0; color:var(--text-soft); font-weight:600;">Ongkir (Rp)</label>
              <input type="text" inputmode="numeric" id="input-dlv-ongkir" value="0" style="width:140px; text-align:right; padding:7px 9px; font-size:13px; font-weight:700;">
            </div>
          </div>

          <!-- KERANJANG -->
          <div id="kasir-cart-zone" class="kasir-zone" style="padding:12px 14px; display:flex; flex-direction:column;">
            <div style="font-size:11px; font-weight:700; color:var(--text-mute); text-transform:uppercase; letter-spacing:0.05em; margin-bottom:8px;">Item</div>

            <div id="keranjang-content" style="flex:1; overflow-y:auto; margin-bottom:8px;"></div>

            <div style="border-top:1.5px solid var(--border); padding-top:8px;">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                <span style="font-size:13px; color:var(--text-soft); font-weight:600;">Diskon <span class="shortcut-hint">F7</span></span>
                <input type="text" id="input-diskon-nota" value="0" style="width:130px; text-align:right; padding:6px 10px; font-size:13px;">
              </div>
              <div id="row-summary-ongkir" style="display:none; justify-content:space-between; align-items:center; margin-bottom:4px; font-size:12px; color:var(--text-soft);">
                <span>Ongkir</span>
                <span id="label-summary-ongkir" style="font-weight:700;">Rp 0</span>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:baseline; padding:4px 0 0 0;">
                <span style="font-size:14px; font-weight:600; color:var(--text-soft);">TOTAL</span>
                <span id="label-total" style="font-size:30px; font-weight:800; color:var(--accent); letter-spacing:-0.02em;">Rp 0</span>
              </div>
            </div>
          </div>

          <!-- PEMBAYARAN -->
          <div class="kasir-zone" style="padding:12px 14px; flex-shrink:0;">
            <div style="font-size:11px; font-weight:700; color:var(--text-mute); text-transform:uppercase; letter-spacing:0.05em; margin-bottom:8px;">Pembayaran</div>

            <div id="payment-error" style="display:none; margin-bottom:8px;" class="inline-error"></div>

            <div style="display:flex; gap:8px; margin-bottom:8px;">
              <div style="flex:1; position:relative;">
                <input type="text" id="input-tunai" placeholder="Tunai (F8)" style="width:100%; padding:11px 12px; font-size:16px; font-weight:700; text-align:right; border:2px solid var(--ok); border-radius:8px;">
              </div>
              <button type="button" data-action="bayar-tunai" style="padding:11px 16px; background:var(--ok); color:#fff; border:none; border-radius:8px; cursor:pointer; font-size:14px; font-weight:700; white-space:nowrap;">+ Tunai</button>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:8px;">
              <button type="button" data-action="bayar-qris" style="padding:10px 8px; font-size:13px; font-weight:700; background:var(--surface); color:var(--accent-text); border:1.5px solid var(--accent); border-radius:8px; cursor:pointer;">
                QRIS <span class="shortcut-hint" style="margin-left:3px;">Alt+Q</span>
              </button>
              <button type="button" data-action="bayar-transfer" style="padding:10px 8px; font-size:13px; font-weight:700; background:var(--surface); color:var(--accent-text); border:1.5px solid var(--accent); border-radius:8px; cursor:pointer;">
                Transfer <span class="shortcut-hint" style="margin-left:3px;">Alt+T</span>
              </button>
            </div>

            <div id="pembayaran-list" style="margin-bottom:8px;"></div>

            <div id="kembalian-info" style="padding:8px 12px; background:var(--ok-soft); border-radius:8px; font-size:14px; font-weight:700; margin-bottom:8px; display:none; color:#047857;">
              Kembalian: <span id="label-kembalian">Rp 0</span>
            </div>

            <div id="after-sale-actions" style="display:none; margin-bottom:8px;">
              <button type="button" data-action="cetak-ulang" style="width:100%; padding:9px; background:var(--warn); color:#fff; border:none; border-radius:8px; cursor:pointer; font-weight:700; font-size:13px;">
                Cetak Ulang Struk
              </button>
            </div>

            <div id="delivery-checkout-actions" style="display:none; grid-template-columns:1.35fr 1fr; gap:8px; margin-bottom:8px;">
              <button type="button" data-action="simpan-pending-delivery" id="btn-pending-delivery" style="padding:10px 8px; font-size:12px; font-weight:700; background:var(--warn-soft); color:#92400e; border:1.5px solid #f59e0b; border-radius:8px; cursor:pointer;">
                Simpan Pending &amp; Invoice
              </button>
              <button type="button" data-action="preview-invoice" style="padding:10px 8px; font-size:12px; font-weight:700; background:var(--surface); color:var(--text-soft); border:1.5px solid var(--border-strong); border-radius:8px; cursor:pointer;">
                Preview Invoice
              </button>
            </div>

            <button type="button" data-action="selesai-bayar" id="btn-bayar" style="width:100%; padding:14px; font-size:16px; font-weight:800; background:var(--accent); color:#fff; border:none; border-radius:8px; cursor:pointer; letter-spacing:0.02em;">
              BAYAR <span class="shortcut-hint" style="background:rgba(255,255,255,0.2); color:#fff; border-color:transparent;">Ctrl+Enter</span>
            </button>

            <button type="button" data-action="reset-keranjang" style="width:100%; padding:8px; margin-top:8px; font-size:12px; background:transparent; color:var(--text-mute); border:1px solid var(--border); border-radius:8px; cursor:pointer;">
              Transaksi Baru <span class="shortcut-hint">Ctrl+B</span>
            </button>
          </div>

        </div>

      </div>
    </div>
  `;

  bindKasirEvents();
  rebindNumeric();
  syncDeliveryUI();
  renderProdukGrid();
  renderKeranjang();
  renderPembayaran();
  refreshDeliveryBadge();
}

function bindKasirEvents() {
  const root = document.getElementById('kasir-root');
  if (!root) return;

  root.addEventListener('click', (e) => {
    const suggestItem = e.target.closest('[data-dlv-suggest-id]');
    if (suggestItem) return; // ditangani mousedown

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const index = btn.dataset.index !== undefined ? parseInt(btn.dataset.index) : null;

    if (action === 'riwayat') window.showRiwayatPenjualan();
    if (action === 'delivery-list') window.showDeliveryList?.();
    if (action === 'mode-walkin') setOrderMode('walkin');
    if (action === 'mode-delivery') setOrderMode('delivery');
    if (action === 'clear-delivery') clearDeliveryForm();
    if (action === 'bayar-tunai') bayarTunai();
    if (action === 'bayar-qris') bayarNonTunai('qris');
    if (action === 'bayar-transfer') bayarNonTunai('transfer');
    if (action === 'selesai-bayar') selesaiBayar();
    if (action === 'simpan-pending-delivery') simpanPendingDelivery();
    if (action === 'preview-invoice') previewDraftInvoice();
    if (action === 'reset-keranjang') resetKeranjang();
    if (action === 'cetak-ulang') cetakUlang();
    if (action === 'hapus-pembayaran') hapusPembayaran(index);
    if (action === 'hapus-item') hapusItem(index);
    if (action === 'qty-minus') ubahQty(index, -1);
    if (action === 'qty-plus') ubahQty(index, 1);
    if (action === 'produk-row') {
      const produk = produkList.find(p => p.id === btn.dataset.produkId);
      if (produk) tambahKeKeranjangDanRefocus(produk);
    }
  });

  // Search input produk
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

  // Enter di nominal tunai -> tambah pembayaran
  document.getElementById('input-tunai').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      bayarTunai();
    }
  });

  document.getElementById('input-diskon-nota').addEventListener('input', hitungTotal);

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
  if (searchQuery) {
    filtered = produkList.filter(p =>
      p.nama.toLowerCase().includes(searchQuery) ||
      (p.barcode && p.barcode.toLowerCase().includes(searchQuery))
    );
  }

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="text-gray">Tidak ada produk</div>';
    return;
  }

  grid.innerHTML = filtered.slice(0, 50).map(p => `
    <div data-action="produk-row" data-produk-id="${escapeHtml(p.id)}" class="produk-row">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:2px;">
        <div style="flex:1; font-weight:600; font-size:14px; color:var(--text); line-height:1.3;">${escapeHtml(p.nama)}</div>
        <div style="font-weight:700; font-size:15px; color:var(--accent); margin-left:12px; white-space:nowrap;">${formatRupiah(p.hargaJual)}</div>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div style="font-size:11px; color:var(--text-mute);">Stok: <span style="font-weight:700; color:${p.stok > 10 ? 'var(--ok)' : p.stok > 0 ? 'var(--warn)' : 'var(--danger)'}">${p.stok}</span></div>
        ${p.barcode ? `<div style="font-size:10px; color:var(--text-mute); font-family:monospace; background:var(--surface-2); padding:2px 6px; border-radius:4px;">${escapeHtml(p.barcode)}</div>` : ''}
      </div>
    </div>
  `).join('');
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
  if (!container) return;

  if (keranjang.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:1.75rem 1rem; color:var(--text-mute); font-size:13px;">Keranjang kosong — scan produk untuk mulai</div>';
  } else {
    container.innerHTML = `
      <table style="width:100%; border-collapse:collapse; font-size:13px; margin-top:0; background:transparent;">
        <thead>
          <tr style="border-bottom:1.5px solid var(--border); text-align:left;">
            <th style="padding:6px 4px; background:transparent;">Item</th>
            <th style="padding:6px 4px; text-align:center; width:84px; background:transparent;">Qty</th>
            <th style="padding:6px 4px; text-align:right; width:100px; background:transparent;">Jumlah</th>
            <th style="padding:6px 4px; width:34px; background:transparent;"></th>
          </tr>
        </thead>
        <tbody>
          ${keranjang.map((it, i) => `
            <tr data-cart-row="${i}" class="${i === activeCartIndex ? 'cart-row-active' : ''}" style="border-bottom:1px solid var(--border);">
              <td style="padding:7px 4px;">
                <div style="font-weight:600; color:var(--text); margin-bottom:3px; font-size:13px;">${escapeHtml(it.nama)}</div>
                <input type="text" inputmode="numeric" data-harga-index="${i}" value="${it.hargaJualSnapshot.toLocaleString('id-ID')}" aria-label="Harga ${escapeHtml(it.nama)}" style="width:110px; padding:4px 8px; text-align:right; font-size:12px; color:var(--text-soft);">
              </td>
              <td style="padding:7px 4px; text-align:center;">
                <div style="display:flex; align-items:center; justify-content:center; gap:4px;">
                  <button type="button" data-action="qty-minus" data-index="${i}" style="width:26px; height:26px; padding:0; background:var(--surface-2); border:1px solid var(--border); border-radius:6px; cursor:pointer; font-weight:700; font-size:15px; color:var(--text-soft);">&minus;</button>
                  <span style="font-weight:700; min-width:26px; text-align:center; font-size:14px;">${it.qty}</span>
                  <button type="button" data-action="qty-plus" data-index="${i}" style="width:26px; height:26px; padding:0; background:var(--surface-2); border:1px solid var(--border); border-radius:6px; cursor:pointer; font-weight:700; font-size:15px; color:var(--text-soft);">+</button>
                </div>
              </td>
              <td data-total-item style="padding:7px 4px; text-align:right; font-weight:700; color:var(--accent); font-size:14px;">${formatRupiah(it.subtotal)}</td>
              <td style="padding:7px 4px; text-align:center;">
                <button type="button" data-action="hapus-item" data-index="${i}" style="width:26px; height:26px; padding:0; background:var(--danger-soft); color:var(--danger); border:none; border-radius:6px; cursor:pointer; font-weight:700; font-size:15px;" title="Hapus (Delete)">&times;</button>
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
      warn.style.marginBottom = '8px';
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
  inputTunai.value = '0';
  clearInlineError();
  inputTunai.focus();
  renderPembayaran();
}

function bayarNonTunai(metode) {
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
  clearInlineError();
  renderPembayaran();
}

function hapusPembayaran(index) {
  pembayaranList.splice(index, 1);
  renderPembayaran();
}

function renderPembayaran() {
  const container = document.getElementById('pembayaran-list');
  const kembalianInfo = document.getElementById('kembalian-info');
  if (!container) return;

  const totalNetto = hitungTotalNetto();
  const kembalian = hitungKembalianTunai(pembayaranList, totalNetto);

  if (pembayaranList.length > 0) {
    container.innerHTML = `
      <div style="background:var(--surface-2); padding:8px 12px; border-radius:8px; border:1px solid var(--border);">
        ${pembayaranList.map((p, i) => `
          <div style="display:flex; justify-content:space-between; align-items:center; padding:4px 0;">
            <span style="font-weight:600; color:var(--text-soft); font-size:13px;">${escapeHtml(capitalize(p.metode))}</span>
            <span style="font-weight:700; color:var(--text); font-size:13px;">${formatRupiah(p.jumlah)}</span>
            <button type="button" data-action="hapus-pembayaran" data-index="${i}" style="padding:2px 8px; background:var(--danger-soft); color:var(--danger); border:none; border-radius:5px; cursor:pointer; font-weight:700; font-size:13px;">&times;</button>
          </div>
        `).join('')}
      </div>
    `;
  } else {
    container.innerHTML = '';
  }

  if (kembalianInfo) {
    if (kembalian > 0) {
      kembalianInfo.style.display = 'block';
      document.getElementById('label-kembalian').textContent = formatRupiah(kembalian);
    } else {
      kembalianInfo.style.display = 'none';
    }
  }

  hitungTotal();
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

  const kembalianInfo = document.getElementById('kembalian-info');
  const kembalianLabel = document.getElementById('label-kembalian');
  if (kembalianInfo && kembalianLabel) {
    const kembalian = hitungKembalianTunai(pembayaranList, totalNetto);
    if (kembalian > 0) {
      kembalianInfo.style.display = 'block';
      kembalianLabel.textContent = formatRupiah(kembalian);
    } else {
      kembalianInfo.style.display = 'none';
    }
  }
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

  const v = validateCheckout(keranjang, pembayaranList, total);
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

    const saved = await simpanPenjualan({
      shiftId: shiftAktif.id,
      items: keranjang,
      diskonNota,
      ongkir: isDelivery ? ongkir : 0,
      tipeOrder: isDelivery ? 'delivery' : 'walkin',
      delivery: deliveryToSave,
      pembayaran: pembayaranList,
      kasir: shiftAktif.kasir
    });

    let savedSale = saved;
    if (!savedSale) {
      const sales = await listPenjualan({ shiftId: shiftAktif.id });
      savedSale = sales[0] || null;
    }
    lastSaleId = savedSale?.id || null;

    if (isDelivery) {
      resetKeranjang();
      await refreshDeliveryBadge();
      if (savedSale) {
        await showInvoiceModal(savedSale, { onCetakStruk: () => cetakStruk(savedSale) });
      }
      return;
    }

    // Walk-in: perilaku cetak tetap sama seperti sebelumnya
    let cetakGagal = false;
    if (savedSale) {
      try {
        await cetakStruk(savedSale);
      } catch (err) {
        console.error('Cetak gagal:', err);
        cetakGagal = true;
      }
    }

    resetKeranjang();
    if (cetakGagal) {
      const actions = document.getElementById('after-sale-actions');
      if (actions) actions.style.display = 'block';
      showInlineError('Transaksi tersimpan, tapi cetak gagal. Gunakan Cetak Ulang.');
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
  if (btn) { btn.disabled = v; btn.style.opacity = v ? '0.5' : '1'; }
  const btnPending = document.getElementById('btn-pending-delivery');
  if (btnPending) { btnPending.disabled = v; btnPending.style.opacity = v ? '0.5' : '1'; }
}

async function cetakUlang() {
  if (!lastSaleId) return;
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
  activeCartIndex = -1;
  orderMode = 'walkin';
  deliveryForm = createEmptyDeliveryForm();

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
  clearInlineError();
  renderProdukGrid();
  renderKeranjang();
  renderPembayaran();
}

// Shortcut lokal kasir — didaftarkan sekali, difilter per tab
let kasirShortcutReady = false;
function initKasirShortcuts() {
  if (kasirShortcutReady) return;
  kasirShortcutReady = true;
  const T = 'kasir';

  registerShortcut('f6', () => {
    if (keranjang.length === 0) { showInlineError('Keranjang kosong'); return false; }
    const i = Math.max(0, keranjang.length - 1);
    setActiveCartRow(i);
    focusElement(`[data-harga-index="${i}"]`);
  }, { tab: T, allowInInput: true });

  registerShortcut('alt+arrowleft', () => {
    if (activeCartIndex >= 0) ubahQty(activeCartIndex, -1);
  }, { tab: T, allowInInput: true });

  registerShortcut('alt+arrowright', () => {
    if (activeCartIndex >= 0) ubahQty(activeCartIndex, 1);
  }, { tab: T, allowInInput: true });

  registerShortcut('delete', () => {
    if (activeCartIndex >= 0 && keranjang[activeCartIndex]) hapusItem(activeCartIndex);
  }, { tab: T });

  registerShortcut('f7', () => focusElement('#input-diskon-nota'), { tab: T, allowInInput: true });
  registerShortcut('f8', () => focusElement('#input-tunai'), { tab: T, allowInInput: true });

  registerShortcut('alt+q', () => bayarNonTunai('qris'), { tab: T, allowInInput: true });
  registerShortcut('alt+t', () => bayarNonTunai('transfer'), { tab: T, allowInInput: true });
  registerShortcut('alt+d', () => {
    if (!document.getElementById('kasir-root')) return false;
    setOrderMode(orderMode === 'delivery' ? 'walkin' : 'delivery');
  }, { tab: T, allowInInput: true });

  registerShortcut('alt+backspace', () => {
    if (pembayaranList.length > 0) hapusPembayaran(pembayaranList.length - 1);
  }, { tab: T, allowInInput: true });

  registerShortcut('ctrl+enter', () => selesaiBayar(), { tab: T, allowInInput: true });

  registerShortcut('ctrl+b', () => resetKeranjang(), { tab: T, allowInInput: true });

  registerShortcut('ctrl+h', () => window.showRiwayatPenjualan(), { tab: T, allowInInput: true });

  registerShortcut('escape', () => {
    const search = document.getElementById('input-search-produk');
    if (document.activeElement === search) return false;
    clearInlineError();
    focusElement('#input-search-produk');
  }, { tab: T });
}

function formatRupiah(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
}

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

window.initKasirUI = initKasirUI;
