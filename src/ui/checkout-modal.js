// Layar Pembayaran Olsera POS V2 & Tampilan Transaksi Selesai / Invoice PNG
import { getByKey } from '../data/db.js';
import { simpanPenjualan } from '../services/saleService.js';
import { upsertPelanggan } from '../services/customerService.js';
import { buatPendingDelivery, updatePendingDelivery, lunasiPendingDelivery } from '../services/deliveryOrderService.js';
import { cetakStruk } from '../services/printService.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { openCustomerDeliveryModal } from './customer-delivery-modal.js';
import {
  validateCheckout,
  hitungKembalianTunai,
  hitungTotalTagihan,
  validateDeliveryInput,
  hitungSaranUangTunai
} from '../core/checkout.js';
import {
  buildInvoiceData,
  renderInvoiceCanvas,
  copyInvoiceImageToClipboard,
  downloadInvoiceImage
} from '../print/renderInvoiceImage.js';
import { showInvoiceModal } from './invoice-modal.js';
import { escapeHtml, formatRupiah, showToast } from './utils.js';

const MODAL_ID = 'checkout-modal';
const LOGO_DATA_URL_RE = /^data:image\/(png|jpe?g|webp);base64,/i;

function preloadLogoImage(dataUrl, timeoutMs = 600) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (img) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const img = new Image();
    img.onload = () => finish(img.width > 0 && img.height > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = dataUrl;
  });
}

const METHOD_META = {
  cash: {
    label: 'CASH',
    fullLabel: 'Tunai (Cash)',
    payMetode: 'tunai',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2"></rect><circle cx="12" cy="12" r="2.5"></circle><path d="M6 12h.01"></path><path d="M18 12h.01"></path></svg>`
  },
  qris: {
    label: 'QRIS',
    fullLabel: 'QRIS',
    payMetode: 'qris',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><path d="M14 14h3v3h-3z"></path><path d="M20 14v.01"></path><path d="M14 20h3"></path><path d="M20 20h.01"></path></svg>`
  },
  transfer: {
    label: 'TRANSFER',
    fullLabel: 'Transfer Bank',
    payMetode: 'transfer',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="22" x2="21" y2="22"></line><line x1="6" y1="18" x2="6" y2="11"></line><line x1="10" y1="18" x2="10" y2="11"></line><line x1="14" y1="18" x2="14" y2="11"></line><line x1="18" y1="18" x2="18" y2="11"></line><polygon points="12 2 20 7 4 7"></polygon></svg>`
  },
  kartu: {
    label: 'KARTU',
    fullLabel: 'Kartu Debit / Kredit',
    payMetode: 'kartu',
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"></rect><line x1="2" y1="10" x2="22" y2="10"></line></svg>`
  },
  pending: {
    label: 'PRE-ORDER / PENDING WA',
    fullLabel: 'Pre-Order / Pending WA',
    payMetode: null,
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg>`
  },
  split: {
    label: 'Dua Pembayaran (Split)',
    fullLabel: 'Dua Pembayaran (Split)',
    payMetode: null,
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5"></path><path d="M8 3H3v5"></path><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"></path><path d="m15 9 6-6"></path></svg>`
  }
};

function capitalize(str) {
  const s = String(str || '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function sanitizeFilename(name) {
  return String(name || 'invoice').replace(/[^a-zA-Z0-9_-]/g, '-');
}

function formatAngka(n) {
  return Math.max(0, Math.round(Number(n) || 0)).toLocaleString('id-ID');
}

function setStatusBanner(el, message, type = 'info') {
  if (!el) return;
  if (!message) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.style.display = 'block';
  el.textContent = message;
  if (type === 'ok') el.className = 'notice-success cm-status-note';
  else if (type === 'warn') el.className = 'notice-warn cm-status-note';
  else if (type === 'error') el.className = 'notice-danger cm-status-note';
  else el.className = 'notice-info cm-status-note';
}

export function openCheckoutModal({
  keranjang = [],
  orderMode = 'walkin',
  deliveryForm = {},
  diskonNota = 0,
  shiftAktif = null,
  metodeAktif = ['tunai', 'qris'],
  editingPendingOrder = null,
  onDeliveryUpdated,
  onEditDelivery,
  onComplete,
  onPendingSaved,
  onClose
} = {}) {
  document.getElementById(MODAL_ID)?.remove();

  const items = Array.isArray(keranjang) ? keranjang.map(it => ({ ...it })) : [];
  const subtotalBarang = items.reduce((sum, it) => sum + Number(it.subtotal || 0), 0);
  const totalQty = items.reduce((sum, it) => sum + Number(it.qty || 0), 0);

  let currentDiskon = Number.isSafeInteger(Number(diskonNota)) && Number(diskonNota) >= 0 ? Number(diskonNota) : 0;
  let currentDelivery = {
    customerId: deliveryForm?.customerId || null,
    nama: String(deliveryForm?.nama || ''),
    telepon: String(deliveryForm?.telepon || ''),
    alamat: String(deliveryForm?.alamat || ''),
    kurir: String(deliveryForm?.kurir || 'Kurir Lokal'),
    resi: String(deliveryForm?.resi || ''),
    catatan: String(deliveryForm?.catatan || ''),
    ongkir: Number.isSafeInteger(Number(deliveryForm?.ongkir)) && Number(deliveryForm?.ongkir) >= 0
      ? Number(deliveryForm.ongkir)
      : 0
  };

  const hasDeliveryData = () => {
    const hasCustomerAndAddr = Boolean(currentDelivery.nama.trim() && currentDelivery.alamat.trim());
    const hasOngkir = Number(currentDelivery.ongkir || 0) > 0;
    return orderMode === 'delivery' || hasCustomerAndAddr || hasOngkir;
  };

  const getTotalNetto = () => hitungTotalTagihan(subtotalBarang, currentDiskon, Number(currentDelivery.ongkir || 0));

  const activeMethods = Array.isArray(metodeAktif) && metodeAktif.length > 0 ? metodeAktif : ['tunai', 'qris'];
  const hasQris = activeMethods.includes('qris');
  const hasTransfer = activeMethods.includes('transfer');
  const hasKartu = activeMethods.includes('kartu');

  const sidebarMethods = [
    'cash',
    ...(hasQris ? ['qris'] : []),
    ...(hasTransfer ? ['transfer'] : []),
    ...(hasKartu ? ['kartu'] : []),
    'pending',
    'split'
  ];

  const splitMethodOptions = [
    { value: 'tunai', label: 'Tunai' },
    ...(hasQris ? [{ value: 'qris', label: 'QRIS' }] : []),
    ...(hasTransfer ? [{ value: 'transfer', label: 'Transfer' }] : []),
    ...(hasKartu ? [{ value: 'kartu', label: 'Kartu' }] : [])
  ];

  let selectedMode = 'cash';
  let cashAmount = getTotalNetto();
  let cashPristine = true; // Ketukan angka pertama langsung mengganti uang pas default
  let splitPayments = [];
  let splitSelectedMetode = 'tunai';
  let busy = false;
  let completedSale = null;

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'cm-v2-title');

  document.body.appendChild(overlay);

  const closeModal = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    if (typeof onClose === 'function') onClose({ completedSale });
  };

  const isSubModalOpen = () => Boolean(document.getElementById('customer-delivery-modal'));

  function showError(msg) {
    const el = overlay.querySelector('#cm-v2-error');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
  }

  function clearError() {
    const el = overlay.querySelector('#cm-v2-error');
    if (!el) return;
    el.textContent = '';
    el.style.display = 'none';
  }

  function setBusy(flag) {
    busy = flag;
    const btn = overlay.querySelector('#cm-v2-submit');
    if (btn) btn.disabled = flag;
  }

  function openInlineCustomerModal() {
    openCustomerDeliveryModal(currentDelivery, {
      onApply: (data) => {
        currentDelivery = {
          customerId: data.customerId || null,
          nama: String(data.nama || ''),
          telepon: String(data.telepon || ''),
          alamat: String(data.alamat || ''),
          kurir: String(data.kurir || 'Kurir Lokal'),
          resi: String(data.resi ?? currentDelivery.resi ?? ''),
          catatan: String(data.catatan || ''),
          ongkir: Number(data.ongkir || 0)
        };
        if (typeof onDeliveryUpdated === 'function') {
          onDeliveryUpdated({ ...currentDelivery });
        }
        // Perbarui default uang pas bila kasir belum mengubah nominal manual
        if (cashPristine) {
          cashAmount = getTotalNetto();
        }
        renderCheckoutView();
      },
      onClear: () => {
        currentDelivery = {
          customerId: null,
          nama: '',
          telepon: '',
          alamat: '',
          kurir: 'Kurir Lokal',
          resi: '',
          catatan: '',
          ongkir: 0
        };
        if (typeof onDeliveryUpdated === 'function') {
          onDeliveryUpdated({ ...currentDelivery });
        }
        if (cashPristine) {
          cashAmount = getTotalNetto();
        }
        renderCheckoutView();
      }
    });
  }

  function renderOrderMiniSummary() {
    const ongkir = Number(currentDelivery.ongkir || 0);
    const total = getTotalNetto();
    return `
      <div class="cm-v2-summary-box">
        <div class="cm-v2-sum-row">
          <span>${items.length} jenis item (${totalQty} pcs)</span>
          <span class="num">${formatRupiah(subtotalBarang)}</span>
        </div>
        ${currentDiskon > 0 ? `
          <div class="cm-v2-sum-row">
            <span>Diskon Nota</span>
            <span class="num cm-v2-warn">-${formatRupiah(currentDiskon)}</span>
          </div>
        ` : ''}
        ${ongkir > 0 ? `
          <div class="cm-v2-sum-row">
            <span>Ongkos Kirim</span>
            <span class="num">${formatRupiah(ongkir)}</span>
          </div>
        ` : ''}
        <div class="cm-v2-sum-row cm-v2-sum-row--total">
          <span>Total Tagihan</span>
          <span class="num">${formatRupiah(total)}</span>
        </div>
      </div>
    `;
  }

  function renderDeliveryMiniCard() {
    const dlvValid = validateDeliveryInput({
      nama: currentDelivery.nama,
      alamat: currentDelivery.alamat,
      ongkir: currentDelivery.ongkir
    });
    if (!dlvValid.ok && !currentDelivery.nama.trim()) return '';
    return `
      <div class="cm-v2-dlv-card">
        <div style="min-width:0; flex:1;">
          <div class="cm-dlv-name">${escapeHtml(currentDelivery.nama || 'Pelanggan belum diisi')}</div>
          <div class="cm-dlv-meta">
            ${currentDelivery.telepon ? `${escapeHtml(currentDelivery.telepon)} &middot; ` : ''}${escapeHtml(currentDelivery.kurir || 'Kurir Lokal')}
          </div>
          ${currentDelivery.alamat ? `<div class="cm-dlv-alamat">${escapeHtml(currentDelivery.alamat)}</div>` : ''}
        </div>
        <button type="button" class="secondary btn-sm" data-cm-action="edit-delivery" style="flex-shrink:0;">Ubah</button>
      </div>
    `;
  }

  function renderCashCenter() {
    const total = getTotalNetto();
    const diff = cashAmount - total;
    let statusHtml = '';
    if (diff > 0) {
      statusHtml = `<div class="cm-v2-diff-pill cm-v2-diff-pill--ok">Kembalian: <strong class="num">${formatRupiah(diff)}</strong></div>`;
    } else if (diff < 0) {
      statusHtml = `<div class="cm-v2-diff-pill cm-v2-diff-pill--danger">Kurang: <strong class="num">${formatRupiah(Math.abs(diff))}</strong></div>`;
    } else {
      statusHtml = `<div class="cm-v2-diff-pill cm-v2-diff-pill--exact">Uang Pas</div>`;
    }

    return `
      <div class="cm-v2-cash-wrap">
        <div class="cm-v2-cash-display-wrap">
          <div id="cm-v2-cash-display" class="cm-v2-cash-display num">${formatAngka(cashAmount)}</div>
          <div id="cm-v2-cash-status" class="cm-v2-cash-status">${statusHtml}</div>
        </div>

        <div class="cm-v2-numpad" role="group" aria-label="Keypad nominal tunai">
          <button type="button" class="cm-v2-key" data-cm-key="1">1</button>
          <button type="button" class="cm-v2-key" data-cm-key="2">2</button>
          <button type="button" class="cm-v2-key" data-cm-key="3">3</button>
          <button type="button" class="cm-v2-key" data-cm-key="4">4</button>
          <button type="button" class="cm-v2-key" data-cm-key="5">5</button>
          <button type="button" class="cm-v2-key" data-cm-key="6">6</button>
          <button type="button" class="cm-v2-key" data-cm-key="7">7</button>
          <button type="button" class="cm-v2-key" data-cm-key="8">8</button>
          <button type="button" class="cm-v2-key" data-cm-key="9">9</button>
          <button type="button" class="cm-v2-key cm-v2-key--clear" data-cm-key="C">C</button>
          <button type="button" class="cm-v2-key" data-cm-key="0">0</button>
          <button type="button" class="cm-v2-key cm-v2-key--double" data-cm-key="00">00</button>
        </div>
      </div>
    `;
  }

  function computeCheckoutKpi() {
    const total = getTotalNetto();
    if (selectedMode === 'pending') {
      return { total, received: 0, change: 0, kurang: 0, isPending: true };
    }
    if (selectedMode === 'cash') {
      return {
        total,
        received: cashAmount,
        change: Math.max(0, cashAmount - total),
        kurang: Math.max(0, total - cashAmount),
        isPending: false
      };
    }
    if (selectedMode === 'split') {
      const received = splitPayments.reduce((s, p) => s + p.jumlah, 0);
      return {
        total,
        received,
        change: hitungKembalianTunai(splitPayments, total),
        kurang: Math.max(0, total - received),
        isPending: false
      };
    }
    return { total, received: total, change: 0, kurang: 0, isPending: false };
  }

  function formatKpiChangeState(kpi) {
    if (kpi.isPending) {
      return { cls: 'cm-v2-kpi--warn', label: 'Status', val: 'Belum Bayar' };
    }
    if (kpi.kurang > 0) {
      return { cls: 'cm-v2-kpi--danger', label: 'Kurang Bayar', val: formatRupiah(kpi.kurang) };
    }
    if (kpi.change > 0) {
      return { cls: 'cm-v2-kpi--ok', label: 'Kembalian', val: formatRupiah(kpi.change) };
    }
    return { cls: 'cm-v2-kpi--ok', label: 'Status', val: selectedMode === 'cash' ? 'Uang Pas' : 'Lunas' };
  }

  function updateCashDisplayInPlace() {
    const displayEl = overlay.querySelector('#cm-v2-cash-display');
    const statusEl = overlay.querySelector('#cm-v2-cash-status');
    const total = getTotalNetto();
    if (displayEl && statusEl) {
      displayEl.textContent = formatAngka(cashAmount);
      const diff = cashAmount - total;
      if (diff > 0) {
        statusEl.innerHTML = `<div class="cm-v2-diff-pill cm-v2-diff-pill--ok">Kembalian: <strong class="num">${formatRupiah(diff)}</strong></div>`;
      } else if (diff < 0) {
        statusEl.innerHTML = `<div class="cm-v2-diff-pill cm-v2-diff-pill--danger">Kurang: <strong class="num">${formatRupiah(Math.abs(diff))}</strong></div>`;
      } else {
        statusEl.innerHTML = `<div class="cm-v2-diff-pill cm-v2-diff-pill--exact">Uang Pas</div>`;
      }
    }

    const kpi = computeCheckoutKpi();
    const kpiState = formatKpiChangeState(kpi);
    const kpiReceived = overlay.querySelector('#cm-v2-kpi-received');
    const kpiCard = overlay.querySelector('#cm-v2-kpi-change-card');
    const kpiLabel = overlay.querySelector('#cm-v2-kpi-change-label');
    const kpiVal = overlay.querySelector('#cm-v2-kpi-change-val');
    if (kpiReceived) kpiReceived.textContent = kpi.isPending ? 'Pending' : formatRupiah(kpi.received);
    if (kpiCard) kpiCard.className = `cm-v2-kpi-card ${kpiState.cls}`;
    if (kpiLabel) kpiLabel.textContent = kpiState.label;
    if (kpiVal) kpiVal.textContent = kpiState.val;
  }

  function pressNumpadKey(key) {
    clearError();
    if (key === 'C') {
      cashAmount = 0;
      cashPristine = false;
      updateCashDisplayInPlace();
      return;
    }
    if (key === 'BACKSPACE') {
      if (cashPristine) {
        cashAmount = 0;
        cashPristine = false;
      } else {
        cashAmount = Math.floor(cashAmount / 10);
      }
      updateCashDisplayInPlace();
      return;
    }
    if (key === '00') {
      if (cashPristine) {
        cashAmount = 0;
        cashPristine = false;
      } else {
        const nextStr = String(cashAmount) + '00';
        if (nextStr.length <= 12) cashAmount = Number(nextStr);
      }
      updateCashDisplayInPlace();
      return;
    }
    if (/^\d$/.test(key)) {
      if (cashPristine || cashAmount === 0) {
        cashAmount = Number(key);
        cashPristine = false;
      } else {
        const nextStr = String(cashAmount) + key;
        if (nextStr.length <= 12) cashAmount = Number(nextStr);
      }
      updateCashDisplayInPlace();
    }
  }

  function renderNonCashCenter(mode) {
    const meta = METHOD_META[mode] || METHOD_META.qris;
    const total = getTotalNetto();
    return `
      <div class="cm-v2-info-wrap">
        <div class="cm-v2-info-card">
          <div class="cm-v2-info-icon">${meta.icon}</div>
          <div class="cm-v2-info-title">${escapeHtml(meta.fullLabel)}</div>
          <div class="cm-v2-info-amount num">${formatRupiah(total)}</div>
          <div class="cm-v2-info-sub">Tagihan akan dicatat lunas pas sebesar nominal di atas.</div>
          ${renderDeliveryMiniCard()}
          ${renderOrderMiniSummary()}
        </div>
      </div>
    `;
  }

  function renderPendingCenter() {
    const check = validateDeliveryInput({
      nama: currentDelivery.nama,
      alamat: currentDelivery.alamat,
      ongkir: currentDelivery.ongkir
    });

    return `
      <div class="cm-v2-info-wrap">
        <div class="cm-v2-info-card cm-v2-info-card--pending">
          <div class="cm-v2-info-title" style="margin-bottom:4px;">Pre-Order / Pending WA</div>
          <div class="cm-v2-info-sub" style="margin-bottom:14px;">
            Order disimpan belum bayar dan langsung membuka gambar Invoice PNG siap tempel ke WhatsApp.
          </div>

          ${check.ok ? `
            <div class="cm-v2-dlv-card cm-v2-dlv-card--ready">
              <div style="min-width:0; flex:1; text-align:left;">
                <div class="cm-dlv-name">${escapeHtml(currentDelivery.nama)}</div>
                <div class="cm-dlv-meta">
                  ${currentDelivery.telepon ? `${escapeHtml(currentDelivery.telepon)} &middot; ` : ''}${escapeHtml(currentDelivery.kurir || 'Kurir Lokal')}
                </div>
                <div class="cm-dlv-alamat">${escapeHtml(currentDelivery.alamat)}</div>
                ${currentDelivery.catatan ? `<div class="cm-dlv-alamat">Catatan: ${escapeHtml(currentDelivery.catatan)}</div>` : ''}
              </div>
              <button type="button" class="secondary btn-sm" data-cm-action="edit-delivery" style="flex-shrink:0;">Ubah Data</button>
            </div>
          ` : `
            <div class="cm-v2-pending-empty">
              <div class="cm-v2-pending-empty-text">Data pelanggan &amp; alamat pengiriman wajib diisi sebelum membuat order pending.</div>
              <button type="button" class="primary cm-v2-fill-dlv-btn" data-cm-action="edit-delivery">
                Isi Data Pelanggan &amp; Ongkir (F4)
              </button>
            </div>
          `}

          ${renderOrderMiniSummary()}
        </div>
      </div>
    `;
  }

  function renderSplitCenter() {
    const total = getTotalNetto();
    const dibayar = splitPayments.reduce((s, p) => s + p.jumlah, 0);
    const sisa = Math.max(0, total - dibayar);
    const kembalian = hitungKembalianTunai(splitPayments, total);

    return `
      <div class="cm-v2-split-wrap">
        <div class="cm-v2-split-card">
          <div class="cm-v2-split-methods" role="group" aria-label="Pilih metode split">
            ${splitMethodOptions.map(opt => `
              <button
                type="button"
                class="cm-v2-split-method-btn ${splitSelectedMetode === opt.value ? 'active' : ''}"
                data-cm-action="split-method"
                data-metode="${opt.value}">
                ${escapeHtml(opt.label)}
              </button>
            `).join('')}
          </div>

          <div class="cm-v2-split-input-row">
            <input
              type="text"
              inputmode="numeric"
              id="cm-v2-split-amount"
              class="num cm-tunai-input"
              placeholder="Nominal pembayaran…"
              value="${sisa > 0 ? sisa.toLocaleString('id-ID') : ''}">
            <button type="button" class="secondary" data-cm-action="split-fill-sisa">Sisa Tagihan</button>
            <button type="button" class="primary" data-cm-action="split-add">+ Tambah</button>
          </div>

          <div class="cm-v2-split-list">
            ${splitPayments.length === 0
              ? `<div class="cm-v2-split-empty">Belum ada pembayaran ditambahkan.</div>`
              : splitPayments.map((p, i) => `
                  <div class="cm-pay-item">
                    <span style="font-weight:700; color:var(--text-soft);">${escapeHtml(capitalize(p.metode))}</span>
                    <span class="num" style="font-weight:800; color:var(--text);">${formatRupiah(p.jumlah)}</span>
                    <button type="button" class="btn-danger cm-pay-del" data-cm-action="remove-split" data-index="${i}" title="Hapus pembayaran">&times;</button>
                  </div>
                `).join('')
            }
          </div>

          ${sisa > 0 ? `
            <div class="pay-status pay-status--due cm-status-lg">
              <span>Sisa Tagihan</span>
              <span class="num">${formatRupiah(sisa)}</span>
            </div>
          ` : `
            <div class="pay-status pay-status--paid cm-status-lg">
              <span>${kembalian > 0 ? 'Kembalian' : 'Pembayaran Lunas'}</span>
              <span class="num">${formatRupiah(kembalian)}</span>
            </div>
          `}

          ${renderOrderMiniSummary()}
        </div>
      </div>
    `;
  }

  function renderCheckoutView() {
    const total = getTotalNetto();
    const kpi = computeCheckoutKpi();
    const kpiState = formatKpiChangeState(kpi);
    const meta = METHOD_META[selectedMode] || METHOD_META.cash;
    const isDlv = hasDeliveryData();
    const saranTunai = selectedMode === 'cash' ? hitungSaranUangTunai(total) : [];
    const dlvBadgeText = isDlv || editingPendingOrder?.noOrder
      ? [
          editingPendingOrder?.noOrder ? `Edit ${editingPendingOrder.noOrder}` : '',
          currentDelivery.nama.trim(),
          currentDelivery.ongkir > 0 ? `Ongkir ${formatRupiah(currentDelivery.ongkir)}` : ''
        ]
          .filter(Boolean)
          .join(' · ')
      : '';

    let centerHtml = '';
    if (selectedMode === 'cash') centerHtml = renderCashCenter();
    else if (selectedMode === 'pending') centerHtml = renderPendingCenter();
    else if (selectedMode === 'split') centerHtml = renderSplitCenter();
    else centerHtml = renderNonCashCenter(selectedMode);

    const footerLabel = selectedMode === 'pending'
      ? (editingPendingOrder?.id ? 'Simpan Revisi &amp; Buat Invoice PNG' : 'Simpan Pending &amp; Buat Invoice PNG')
      : 'Bayar';

    overlay.innerHTML = `
      <div class="pos-modal pos-modal--olsera-pay" data-modal-card>
        <div class="cm-v2-shell">
          <!-- KOLOM KIRI (270px, panel gelap kontras) -->
          <aside class="cm-v2-sidebar" aria-label="Pilih cara pembayaran">
            <div class="cm-v2-sidebar-head">Pilih Cara Pembayaran</div>
            <div class="cm-v2-method-list">
              ${sidebarMethods.map(m => {
                const info = METHOD_META[m];
                return `
                  <button
                    type="button"
                    class="cm-v2-nav-btn ${selectedMode === m ? 'active' : ''}"
                    data-cm-action="select-mode"
                    data-mode="${m}">
                    <span class="cm-v2-nav-icon">${info.icon}</span>
                    <span class="cm-v2-nav-label">${escapeHtml(info.label)}</span>
                  </button>
                `;
              }).join('')}
            </div>
            <div class="cm-v2-sidebar-foot">
              <div class="cm-v2-sf-row">
                <span>${items.length} item &middot; ${totalQty} pcs</span>
                ${shiftAktif?.kasir ? `<span>${escapeHtml(shiftAktif.kasir)}</span>` : ''}
              </div>
              <button type="button" class="cm-v2-sf-dlv-btn" data-cm-action="edit-delivery">
                ${currentDelivery.nama.trim() ? 'Ubah Pelanggan / Ongkir' : '+ Pelanggan &amp; Ongkir (F4)'}
              </button>
            </div>
          </aside>

          <!-- KOLOM KANAN (flex: 1, putih bersih) -->
          <div class="cm-v2-main">
            <!-- Top Bar Aksen (56px) -->
            <div class="cm-v2-topbar">
              <div class="cm-v2-topbar-left">
                <span class="cm-v2-topbar-icon">${meta.icon}</span>
                <div style="min-width:0;">
                  <div class="cm-v2-topbar-title">
                    <span id="cm-v2-title">${escapeHtml(meta.label)}</span>
                    <span class="cm-v2-topbar-sep">&middot;</span>
                    <span class="num">${formatRupiah(total)}</span>
                  </div>
                  ${dlvBadgeText ? `<div class="cm-v2-topbar-badge">${escapeHtml(dlvBadgeText)}</div>` : ''}
                </div>
              </div>

              <div class="cm-v2-topbar-right">
                ${saranTunai.length > 0 ? `
                  <div class="cm-v2-quick-pills" aria-label="Saran uang tunai">
                    ${saranTunai.map(val => `
                      <button type="button" class="cm-v2-quick-pill num" data-cm-action="quick-cash" data-amount="${val}">
                        ${formatAngka(val)}
                      </button>
                    `).join('')}
                  </div>
                ` : ''}
                <button type="button" class="cm-v2-close" data-cm-close aria-label="Tutup">&times;</button>
              </div>
            </div>

            <!-- 3-KPI Ringkas Kontras Tinggi -->
            <div class="cm-v2-kpi-strip" aria-label="Ringkasan nominal pembayaran">
              <div class="cm-v2-kpi-card">
                <span class="cm-v2-kpi-label">Total Tagihan</span>
                <strong id="cm-v2-kpi-total" class="cm-v2-kpi-val num">${formatRupiah(total)}</strong>
              </div>
              <div class="cm-v2-kpi-card">
                <span class="cm-v2-kpi-label">Total Diterima</span>
                <strong id="cm-v2-kpi-received" class="cm-v2-kpi-val num">${kpi.isPending ? 'Pending' : formatRupiah(kpi.received)}</strong>
              </div>
              <div id="cm-v2-kpi-change-card" class="cm-v2-kpi-card ${kpiState.cls}">
                <span id="cm-v2-kpi-change-label" class="cm-v2-kpi-label">${escapeHtml(kpiState.label)}</span>
                <strong id="cm-v2-kpi-change-val" class="cm-v2-kpi-val num">${escapeHtml(kpiState.val)}</strong>
              </div>
            </div>

            <!-- Area Tengah (flex: 1) -->
            <div class="cm-v2-center">
              <div id="cm-v2-error" class="inline-error cm-v2-error" style="display:none;"></div>
              ${centerHtml}
            </div>

            <!-- Footer Hijau Full-Width (52px) -->
            <button
              type="button"
              id="cm-v2-submit"
              class="cm-v2-pay-btn"
              data-cm-action="${selectedMode === 'pending' ? 'save-pending' : 'submit'}">
              <span>${footerLabel}</span>
              <span class="shortcut-hint shortcut-hint--invert">${selectedMode === 'pending' ? 'F12 / Ctrl+Enter' : 'Enter / F12'}</span>
            </button>
          </div>
        </div>
      </div>
    `;

    if (selectedMode === 'split') {
      const splitInput = overlay.querySelector('#cm-v2-split-amount');
      if (splitInput) {
        bindNumericInput(splitInput);
        splitInput.addEventListener('focus', () => splitInput.select());
        splitInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.ctrlKey) {
            const val = readNumericInput(splitInput);
            const dibayar = splitPayments.reduce((s, p) => s + p.jumlah, 0);
            if (dibayar < getTotalNetto() && val > 0) {
              e.preventDefault();
              e.stopImmediatePropagation();
              addSplitPayment();
            }
          }
        });
        setTimeout(() => {
          splitInput.focus();
          splitInput.select();
        }, 0);
      }
    }
  }

  function addSplitPayment() {
    const input = overlay.querySelector('#cm-v2-split-amount');
    const nominal = readNumericInput(input);
    if (!Number.isSafeInteger(nominal) || nominal <= 0) {
      showError('Isi nominal pembayaran terlebih dahulu');
      input?.focus();
      return;
    }
    splitPayments.push({ metode: splitSelectedMetode, jumlah: nominal });
    clearError();
    renderCheckoutView();
  }

  function fillSplitSisa() {
    const input = overlay.querySelector('#cm-v2-split-amount');
    if (!input) return;
    const total = getTotalNetto();
    const dibayar = splitPayments.reduce((s, p) => s + p.jumlah, 0);
    const sisa = Math.max(0, total - dibayar);
    input.value = sisa > 0 ? sisa.toLocaleString('id-ID') : '';
    clearError();
    input.focus();
    input.select();
  }

  async function savePendingDeliveryOrder() {
    if (busy) return;
    const check = validateDeliveryInput({
      nama: currentDelivery.nama,
      alamat: currentDelivery.alamat,
      ongkir: currentDelivery.ongkir
    });
    if (!check.ok) {
      showError(check.message || 'Data pelanggan & alamat pengiriman wajib diisi');
      return;
    }

    setBusy(true);
    try {
      const deliveryPayload = {
        customerId: currentDelivery.customerId || null,
        nama: currentDelivery.nama.trim(),
        telepon: currentDelivery.telepon.trim(),
        alamat: currentDelivery.alamat.trim(),
        kurir: currentDelivery.kurir.trim() || 'Kurir Lokal',
        resi: currentDelivery.resi.trim(),
        catatan: currentDelivery.catatan.trim(),
        statusKirim: 'menunggu_bayar'
      };
      const order = editingPendingOrder?.id
        ? await updatePendingDelivery(editingPendingOrder.id, {
            items,
            diskonNota: currentDiskon,
            ongkir: Number(currentDelivery.ongkir || 0),
            delivery: deliveryPayload,
            kasir: shiftAktif?.kasir || ''
          })
        : await buatPendingDelivery({
            items,
            diskonNota: currentDiskon,
            ongkir: Number(currentDelivery.ongkir || 0),
            delivery: deliveryPayload,
            kasir: shiftAktif?.kasir || ''
          });

      if (typeof onPendingSaved === 'function') await onPendingSaved(order);
      closeModal();
      showToast(
        editingPendingOrder?.id
          ? `Revisi order ${order?.noOrder || ''} disimpan`
          : `Delivery order ${order?.noOrder || ''} disimpan pending`,
        'success'
      );
      await showInvoiceModal(order);
    } catch (err) {
      showError('Gagal simpan pending: ' + err.message);
      setBusy(false);
    }
  }

  async function submitCheckout() {
    if (busy) return;
    if (!shiftAktif?.id) {
      showError('Shift kasir tidak aktif');
      return;
    }

    const totalNetto = getTotalNetto();
    const isDelivery = hasDeliveryData();

    let effectivePayments = [];
    if (selectedMode === 'cash') {
      effectivePayments = [{ metode: 'tunai', jumlah: cashAmount }];
    } else if (selectedMode === 'split') {
      effectivePayments = [...splitPayments];
    } else {
      const payMetode = METHOD_META[selectedMode]?.payMetode || 'tunai';
      effectivePayments = [{ metode: payMetode, jumlah: totalNetto }];
    }

    if (isDelivery || editingPendingOrder?.id) {
      const dv = validateDeliveryInput({
        nama: currentDelivery.nama,
        alamat: currentDelivery.alamat,
        ongkir: currentDelivery.ongkir
      });
      if (!dv.ok) {
        showError(dv.message || 'Data pelanggan & alamat pengiriman belum lengkap');
        return;
      }
    }

    const v = validateCheckout(items, effectivePayments, totalNetto);
    if (!v.ok) {
      if (v.reason === 'keranjang-kosong') showError('Keranjang kosong');
      else if (v.reason === 'belum-bayar') showError('Belum ada pembayaran — tambahkan metode bayar');
      else if (v.reason === 'kurang-bayar') showError(`Kurang bayar ${formatRupiah(v.kurang)}`);
      return;
    }

    setBusy(true);
    try {
      let savedSale;
      if (editingPendingOrder?.id) {
        await updatePendingDelivery(editingPendingOrder.id, {
          items,
          diskonNota: currentDiskon,
          ongkir: Number(currentDelivery.ongkir || 0),
          delivery: {
            customerId: currentDelivery.customerId || null,
            nama: currentDelivery.nama.trim(),
            telepon: currentDelivery.telepon.trim(),
            alamat: currentDelivery.alamat.trim(),
            kurir: currentDelivery.kurir.trim() || 'Kurir Lokal',
            resi: currentDelivery.resi.trim(),
            catatan: currentDelivery.catatan.trim(),
            statusKirim: 'menunggu_bayar'
          },
          kasir: shiftAktif?.kasir || ''
        });
        const { sale } = await lunasiPendingDelivery(editingPendingOrder.id, {
          shiftId: shiftAktif.id,
          pembayaran: effectivePayments,
          kasir: shiftAktif.kasir
        });
        savedSale = sale;
      } else {
        let deliveryToSave = null;
        if (isDelivery) {
          const customer = await upsertPelanggan({
            id: currentDelivery.customerId || undefined,
            nama: currentDelivery.nama,
            telepon: currentDelivery.telepon || '',
            alamat: currentDelivery.alamat,
            catatan: currentDelivery.catatan || ''
          });
          deliveryToSave = {
            customerId: customer.id,
            nama: customer.nama,
            telepon: customer.telepon,
            alamat: customer.alamat,
            kurir: currentDelivery.kurir.trim() || 'Kurir Lokal',
            resi: currentDelivery.resi.trim(),
            catatan: currentDelivery.catatan.trim(),
            statusKirim: 'diproses'
          };
        }

        savedSale = await simpanPenjualan({
          shiftId: shiftAktif.id,
          items,
          diskonNota: currentDiskon,
          ongkir: isDelivery ? Number(currentDelivery.ongkir || 0) : 0,
          tipeOrder: isDelivery ? 'delivery' : 'walkin',
          delivery: deliveryToSave,
          pembayaran: effectivePayments,
          kasir: shiftAktif.kasir
        });
      }

      completedSale = savedSale;
      if (typeof onComplete === 'function') {
        await onComplete(savedSale, { diskonNota: currentDiskon, ongkir: currentDelivery.ongkir });
      }
      document.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      await openTransactionDoneModal(savedSale, {
        onClose: () => {
          if (typeof onClose === 'function') onClose({ completedSale: savedSale });
        }
      });
    } catch (err) {
      showError('Gagal menyimpan transaksi: ' + err.message);
      setBusy(false);
    }
  }

  const triggerPrimaryAction = () => {
    if (selectedMode === 'pending') savePendingDeliveryOrder();
    else submitCheckout();
  };

  // --- EVENTS ---
  const onKeyDown = (e) => {
    if (isSubModalOpen()) return;

    // View checkout
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeModal();
      return;
    }
    if (e.key === 'F12' || (e.ctrlKey && e.key === 'Enter')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      triggerPrimaryAction();
      return;
    }
    if (e.key === 'F4') {
      e.preventDefault();
      e.stopImmediatePropagation();
      openInlineCustomerModal();
      return;
    }
    if (e.altKey && e.key.toLowerCase() === 'q' && hasQris) {
      e.preventDefault();
      e.stopImmediatePropagation();
      selectedMode = 'qris';
      renderCheckoutView();
      return;
    }
    if (e.altKey && e.key.toLowerCase() === 't' && hasTransfer) {
      e.preventDefault();
      e.stopImmediatePropagation();
      selectedMode = 'transfer';
      renderCheckoutView();
      return;
    }
    if (e.altKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      e.stopImmediatePropagation();
      selectedMode = 'cash';
      renderCheckoutView();
      return;
    }
    if (e.altKey && e.key === 'Backspace' && selectedMode === 'split') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (splitPayments.length > 0) {
        splitPayments.pop();
        renderCheckoutView();
      }
      return;
    }

    // Keyboard numpad langsung saat mode CASH
    if (selectedMode === 'cash' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        pressNumpadKey(e.key);
        return;
      }
      if (e.key === 'Backspace') {
        e.preventDefault();
        e.stopImmediatePropagation();
        pressNumpadKey('BACKSPACE');
        return;
      }
      if (e.key === 'Delete' || e.key.toLowerCase() === 'c') {
        e.preventDefault();
        e.stopImmediatePropagation();
        pressNumpadKey('C');
        return;
      }
    }

    if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) {
      const focusedBtn = document.activeElement?.closest?.('button[data-cm-action], button[data-cm-close], button[data-cm-key]');
      if (!focusedBtn || focusedBtn.id === 'cm-v2-submit') {
        e.preventDefault();
        e.stopImmediatePropagation();
        triggerPrimaryAction();
      }
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-cm-close]')) {
      closeModal();
      return;
    }

    const keyBtn = e.target.closest('[data-cm-key]');
    if (keyBtn) {
      pressNumpadKey(keyBtn.dataset.cmKey);
      return;
    }

    const btn = e.target.closest('[data-cm-action]');
    if (!btn) return;
    const action = btn.dataset.cmAction;

    if (action === 'select-mode') {
      const next = btn.dataset.mode;
      if (sidebarMethods.includes(next)) {
        selectedMode = next;
        clearError();
        renderCheckoutView();
      }
    }
    if (action === 'quick-cash') {
      const val = Number(btn.dataset.amount);
      if (Number.isSafeInteger(val) && val > 0) {
        cashAmount = val;
        cashPristine = false;
        clearError();
        updateCashDisplayInPlace();
      }
    }
    if (action === 'edit-delivery') {
      openInlineCustomerModal();
    }
    if (action === 'split-method') {
      splitSelectedMetode = btn.dataset.metode;
      renderCheckoutView();
    }
    if (action === 'split-fill-sisa') fillSplitSisa();
    if (action === 'split-add') addSplitPayment();
    if (action === 'remove-split') {
      const idx = Number(btn.dataset.index);
      if (splitPayments[idx]) {
        splitPayments.splice(idx, 1);
        renderCheckoutView();
      }
    }
    if (action === 'save-pending') savePendingDeliveryOrder();
    if (action === 'submit') submitCheckout();
  });

  renderCheckoutView();
}

const DONE_MODAL_ID = 'transaction-done-modal';

export async function openTransactionDoneModal(sale, { onClose } = {}) {
  document.getElementById(DONE_MODAL_ID)?.remove();

  const isSaleDelivery = sale?.tipeOrder === 'delivery' || Boolean(sale?.delivery?.nama);
  const noStruk = sale?.noStruk || sale?.noOrder || '-';
  const metodeLabel = (Array.isArray(sale?.pembayaran) ? sale.pembayaran : [])
    .map(p => capitalize(p.metode))
    .filter((v, i, arr) => v && arr.indexOf(v) === i)
    .join(' + ') || 'Tunai';
  const totalNetto = Number(sale?.totalNetto || 0);
  const dibayar = Number(sale?.dibayar ?? totalNetto);
  const kembalian = Number(sale?.kembalian || 0);
  let completedCanvas = null;

  const printerIcon = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>`;
  const plusIcon = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`;
  const checkIcon = `<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

  const overlay = document.createElement('div');
  overlay.id = DONE_MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'tdm-title');

  if (isSaleDelivery) {
    overlay.innerHTML = `
      <div class="pos-modal pos-modal--done pos-modal--done-delivery" data-modal-card>
        <div class="pos-modal-head cm-done-head">
          <div style="display:flex; align-items:center; gap:12px; min-width:0;">
            <div class="cm-olsera-check cm-olsera-check--sm">${checkIcon}</div>
            <div style="min-width:0;">
              <h2 id="tdm-title" class="pos-modal-title">Transaksi Berhasil</h2>
              <div class="pos-modal-subtitle">No. Struk: <strong class="num">${escapeHtml(noStruk)}</strong> &middot; ${escapeHtml(metodeLabel)}</div>
            </div>
          </div>
          <button type="button" class="pos-modal-close" data-tdm-close aria-label="Tutup">&times;</button>
        </div>

        <div class="pos-modal-body" style="display:flex; flex-direction:column; gap:12px;">
          <div class="cm-olsera-figures cm-olsera-figures--inline">
            <div class="cm-olsera-figure">
              <div class="cm-olsera-fig-label">Total Pembayaran</div>
              <div class="cm-olsera-fig-val num">${formatAngka(dibayar)}</div>
              ${dibayar !== totalNetto ? `<div class="cm-olsera-fig-sub num">Tagihan ${formatRupiah(totalNetto)}</div>` : ''}
            </div>
            <div class="cm-olsera-figure">
              <div class="cm-olsera-fig-label">Kembalian</div>
              <div class="cm-olsera-fig-val num ${kembalian > 0 ? 'cm-olsera-fig-val--ok' : ''}">${formatAngka(kembalian)}</div>
            </div>
          </div>

          <div id="cm-done-status" style="display:none;"></div>
          <div class="cm-invoice-preview" data-cm-invoice-host></div>
        </div>

        <div class="pos-modal-foot cm-done-foot">
          <button type="button" class="primary" data-tdm-action="copy-invoice">
            Salin Invoice (Ctrl+V)
          </button>
          <button type="button" class="secondary" data-tdm-action="download-invoice">
            Download PNG
          </button>
          <button type="button" class="cm-btn-cetak-resi cm-btn-cetak-resi--compact" data-tdm-action="print-receipt">
            ${printerIcon}
            <span>Cetak Resi</span>
            <span class="shortcut-hint shortcut-hint--invert">F10 / Ctrl+P</span>
          </button>
          <button type="button" class="cm-btn-baru cm-btn-baru--compact" id="cm-btn-new-trx" data-tdm-close>
            ${plusIcon}
            <span>Baru</span>
            <span class="shortcut-hint shortcut-hint--invert">Enter</span>
          </button>
        </div>
      </div>
    `;
  } else {
    overlay.innerHTML = `
      <div class="pos-modal pos-modal--done pos-modal--done-olsera" data-modal-card>
        <div class="cm-olsera-done">
          <div class="cm-olsera-check">${checkIcon}</div>
          <h2 id="tdm-title" class="cm-olsera-nostruk num">${escapeHtml(noStruk)}</h2>
          <div class="cm-olsera-meta">${escapeHtml(metodeLabel)}${dibayar !== totalNetto ? ` &middot; Tagihan <span class="num">${formatRupiah(totalNetto)}</span>` : ''}</div>

          <div class="cm-olsera-figures">
            <div class="cm-olsera-figure">
              <div class="cm-olsera-fig-label">Total Pembayaran</div>
              <div class="cm-olsera-fig-val num">${formatAngka(dibayar)}</div>
            </div>
            <div class="cm-olsera-figure">
              <div class="cm-olsera-fig-label">Kembalian</div>
              <div class="cm-olsera-fig-val num ${kembalian > 0 ? 'cm-olsera-fig-val--ok' : ''}">${formatAngka(kembalian)}</div>
            </div>
          </div>

          <div id="cm-done-status" style="display:none; width:100%;"></div>

          <div class="cm-olsera-actions">
            <button type="button" class="cm-btn-cetak-resi" data-tdm-action="print-receipt">
              ${printerIcon}
              <span>Cetak Resi</span>
              <span class="shortcut-hint shortcut-hint--invert">F10 / Ctrl+P</span>
            </button>
            <button type="button" class="cm-btn-baru" id="cm-btn-new-trx" data-tdm-close>
              ${plusIcon}
              <span>Baru</span>
              <span class="shortcut-hint shortcut-hint--invert">Enter / Esc</span>
            </button>
          </div>
        </div>
      </div>
    `;
  }

  document.body.appendChild(overlay);
  const statusEl = overlay.querySelector('#cm-done-status');

  const closeDone = () => {
    document.removeEventListener('keydown', onDoneKeyDown, true);
    overlay.remove();
    if (typeof onClose === 'function') onClose({ completedSale: sale });
  };

  async function handlePrintReceipt() {
    if (!sale) return;
    try {
      await cetakStruk(sale);
      setStatusBanner(statusEl, 'Perintah cetak resi dikirim.', 'ok');
    } catch (err) {
      setStatusBanner(statusEl, `Gagal cetak resi: ${err.message}`, 'error');
    }
  }

  async function handleCopyInvoice() {
    if (!completedCanvas) return;
    const btn = overlay.querySelector('[data-tdm-action="copy-invoice"]');
    if (btn) btn.disabled = true;
    setStatusBanner(statusEl, 'Menyalin gambar invoice ke clipboard…', 'info');
    try {
      const res = await copyInvoiceImageToClipboard(completedCanvas);
      if (res?.ok) {
        setStatusBanner(statusEl, 'Tersalin ke clipboard — tinggal Ctrl+V di WhatsApp.', 'ok');
      } else {
        setStatusBanner(statusEl, `Gagal menyalin gambar${res?.message ? ` (${res.message})` : ''}. Gunakan Download PNG.`, 'error');
      }
    } catch (err) {
      setStatusBanner(statusEl, `Gagal menyalin gambar (${err.message}). Gunakan Download PNG.`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleDownloadInvoice() {
    if (!completedCanvas || !sale) return;
    const filename = `invoice-${sanitizeFilename(noStruk)}.png`;
    try {
      await downloadInvoiceImage(completedCanvas, filename);
      setStatusBanner(statusEl, `PNG berhasil diunduh: ${filename}`, 'ok');
    } catch (err) {
      setStatusBanner(statusEl, `Gagal download PNG: ${err.message}`, 'error');
    }
  }

  const onDoneKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeDone();
      return;
    }
    if (e.key === 'F10' || (e.ctrlKey && e.key.toLowerCase() === 'p')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      handlePrintReceipt();
      return;
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) {
      const activeBtn = document.activeElement?.closest?.('button[data-tdm-action]');
      if (!activeBtn) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeDone();
      }
    }
  };
  document.addEventListener('keydown', onDoneKeyDown, true);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-tdm-close]')) {
      closeDone();
      return;
    }
    const btn = e.target.closest('[data-tdm-action]');
    if (!btn) return;
    const action = btn.dataset.tdmAction;
    if (action === 'print-receipt') handlePrintReceipt();
    if (action === 'copy-invoice') handleCopyInvoice();
    if (action === 'download-invoice') handleDownloadInvoice();
  });

  if (isSaleDelivery) {
    try {
      let tokoValue = { nama: 'Toko Saya', alamat: '', telp: '', rekening: '' };
      const tokoMeta = await getByKey('meta', 'toko');
      if (tokoMeta?.value) tokoValue = { ...tokoValue, ...tokoMeta.value };
      let logoImage = null;
      try {
        const logoMeta = await getByKey('meta', 'tokoLogo');
        const logoVal = logoMeta?.value;
        if (typeof logoVal === 'string' && LOGO_DATA_URL_RE.test(logoVal)) {
          logoImage = await preloadLogoImage(logoVal, 600);
        }
      } catch (logoErr) {
        console.warn('Gagal memuat logo toko:', logoErr);
      }
      const data = buildInvoiceData(sale, tokoValue);
      completedCanvas = renderInvoiceCanvas(data, { logoImage });
      completedCanvas.style.cssText = 'max-width:100%; height:auto; display:block; margin:0 auto; border:1px solid var(--border); border-radius:8px; background:#fff;';
      const host = overlay.querySelector('[data-cm-invoice-host]');
      if (host) {
        host.innerHTML = '';
        host.appendChild(completedCanvas);
      }
    } catch (err) {
      setStatusBanner(statusEl, `Gagal membuat preview invoice: ${err.message}`, 'error');
    }
    showToast(`Transaksi delivery ${noStruk} tersimpan`, 'success');
    overlay.querySelector('[data-tdm-action="copy-invoice"]')?.focus();
  } else {
    showToast(`Transaksi ${noStruk} tersimpan`, 'success');
    overlay.querySelector('#cm-btn-new-trx')?.focus();
  }
}
