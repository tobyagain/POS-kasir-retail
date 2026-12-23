// Modal Pop-up #2 (Checkout Pembayaran) & Pop-up #3 (Transaksi Selesai / Cetak & Invoice)
import { getByKey } from '../data/db.js';
import { simpanPenjualan } from '../services/saleService.js';
import { upsertPelanggan } from '../services/customerService.js';
import { buatPendingDelivery } from '../services/deliveryOrderService.js';
import { cetakStruk } from '../services/printService.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import {
  validateCheckout,
  hitungKembalianTunai,
  hitungTotalTagihan,
  validateDeliveryInput,
  resolveCheckoutPayments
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
const QUICK_CASH_VALUES = [
  { label: '10rb', value: 10000 },
  { label: '20rb', value: 20000 },
  { label: '50rb', value: 50000 },
  { label: '100rb', value: 100000 },
  { label: '200rb', value: 200000 }
];

function capitalize(str) {
  const s = String(str || '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function sanitizeFilename(name) {
  return String(name || 'invoice').replace(/[^a-zA-Z0-9_-]/g, '-');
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
  if (type === 'ok') {
    el.className = 'notice-success cm-status-note';
  } else if (type === 'warn') {
    el.className = 'notice-warn cm-status-note';
  } else if (type === 'error') {
    el.className = 'notice-danger cm-status-note';
  } else {
    el.className = 'notice-info cm-status-note';
  }
}

export function openCheckoutModal({
  keranjang = [],
  orderMode = 'walkin',
  deliveryForm = {},
  diskonNota = 0,
  shiftAktif = null,
  metodeAktif = ['tunai', 'qris'],
  onEditDelivery,
  onComplete,
  onPendingSaved,
  onClose
} = {}) {
  document.getElementById(MODAL_ID)?.remove();

  const isDelivery = orderMode === 'delivery';
  const items = Array.isArray(keranjang) ? keranjang.map(it => ({ ...it })) : [];
  const subtotalBarang = items.reduce((sum, it) => sum + Number(it.subtotal || 0), 0);
  const totalQty = items.reduce((sum, it) => sum + Number(it.qty || 0), 0);

  let currentDiskon = Number.isSafeInteger(Number(diskonNota)) && Number(diskonNota) >= 0 ? Number(diskonNota) : 0;
  let currentOngkir = isDelivery && Number.isSafeInteger(Number(deliveryForm?.ongkir)) && Number(deliveryForm?.ongkir) >= 0
    ? Number(deliveryForm.ongkir)
    : 0;
  let pembayaranList = [];
  let tunaiManualDirty = false;
  let busy = false;
  let view = 'checkout'; // 'checkout' | 'done'
  let completedSale = null;
  let completedCanvas = null;

  const activeMethods = Array.isArray(metodeAktif) && metodeAktif.length > 0 ? metodeAktif : ['tunai', 'qris'];
  const nonTunaiSet = new Set(activeMethods.filter(m => m !== 'tunai'));
  if (isDelivery) nonTunaiSet.add('transfer');

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'cm-title');

  document.body.appendChild(overlay);

  const getTotalNetto = () => hitungTotalTagihan(subtotalBarang, currentDiskon, isDelivery ? currentOngkir : 0);

  const closeModal = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    if (typeof onClose === 'function') onClose({ completedSale });
  };

  // --- VIEW 1: CHECKOUT ---
  function renderCheckoutView() {
    view = 'checkout';
    const dlvNama = String(deliveryForm?.nama || '').trim();
    const dlvTelp = String(deliveryForm?.telepon || '').trim();
    const dlvAlamat = String(deliveryForm?.alamat || '').trim();
    const dlvKurir = String(deliveryForm?.kurir || 'Kurir Lokal').trim();

    const methodButtons = [];
    if (nonTunaiSet.has('qris')) {
      methodButtons.push(`
        <button type="button" class="cm-method-btn" data-cm-action="pay-method" data-metode="qris">
          QRIS <span class="shortcut-hint">Alt+Q</span>
        </button>`);
    }
    if (nonTunaiSet.has('transfer')) {
      methodButtons.push(`
        <button type="button" class="cm-method-btn" data-cm-action="pay-method" data-metode="transfer">
          Transfer <span class="shortcut-hint">Alt+T</span>
        </button>`);
    }
    if (nonTunaiSet.has('kartu')) {
      methodButtons.push(`
        <button type="button" class="cm-method-btn cm-method-btn--neutral" data-cm-action="pay-method" data-metode="kartu">
          Kartu
        </button>`);
    }

    overlay.innerHTML = `
      <div class="pos-modal pos-modal--checkout" data-modal-card>
        <div class="pos-modal-head">
          <div style="min-width:0;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span class="badge ${isDelivery ? 'badge-warning' : 'badge-info'}">${isDelivery ? 'DELIVERY' : 'TOKO'}</span>
              <h2 id="cm-title" class="pos-modal-title">Pembayaran Checkout</h2>
            </div>
            <div class="pos-modal-subtitle">${items.length} jenis item &middot; ${totalQty} pcs${shiftAktif?.kasir ? ` &middot; Kasir ${escapeHtml(shiftAktif.kasir)}` : ''}</div>
          </div>
          <button type="button" class="pos-modal-close" data-cm-close aria-label="Tutup">&times;</button>
        </div>

        <div class="pos-modal-body cm-grid">
          <!-- KIRI: RINGKASAN ORDER -->
          <section class="cm-col cm-col--summary" aria-label="Ringkasan order">
            <div class="cdm-section-label" style="margin-bottom:6px;">Ringkasan Order</div>

            ${isDelivery ? `
              <div class="cm-dlv-card">
                <div style="min-width:0; flex:1;">
                  <div class="cm-dlv-name">${dlvNama ? escapeHtml(dlvNama) : '<span style="color:var(--danger-text);">Pelanggan belum diisi</span>'}</div>
                  <div class="cm-dlv-meta">
                    ${dlvTelp ? `${escapeHtml(dlvTelp)} &middot; ` : ''}${escapeHtml(dlvKurir)}
                  </div>
                  ${dlvAlamat ? `<div class="cm-dlv-alamat">${escapeHtml(dlvAlamat)}</div>` : ''}
                </div>
                ${typeof onEditDelivery === 'function' ? `
                  <button type="button" class="secondary btn-sm" data-cm-action="edit-delivery" style="flex-shrink:0;">Ubah Pelanggan</button>
                ` : ''}
              </div>
            ` : ''}

            <div class="cm-item-list">
              ${items.map(it => `
                <div class="cm-item-row">
                  <div style="min-width:0; flex:1;">
                    <div class="cm-item-name">${escapeHtml(it.nama)}</div>
                    <div class="cm-item-sub num">${it.qty} &times; ${formatRupiah(it.hargaJualSnapshot)}</div>
                  </div>
                  <div class="cm-item-total num">${formatRupiah(it.subtotal)}</div>
                </div>
              `).join('')}
            </div>

            <div class="cm-totals">
              <div class="cm-total-line">
                <span>Subtotal Barang</span>
                <span class="num" style="font-weight:700;">${formatRupiah(subtotalBarang)}</span>
              </div>
              <div class="cm-total-line">
                <label for="cm-diskon" style="margin:0; font-weight:600; color:var(--text-soft);">Diskon Nota (Rp)</label>
                <input type="text" inputmode="numeric" id="cm-diskon" class="num" value="${currentDiskon.toLocaleString('id-ID')}" style="width:130px; text-align:right; padding:5px 9px; font-weight:700;">
              </div>
              ${isDelivery ? `
                <div class="cm-total-line">
                  <label for="cm-ongkir" style="margin:0; font-weight:600; color:var(--text-soft);">Ongkir (Rp)</label>
                  <input type="text" inputmode="numeric" id="cm-ongkir" class="num" value="${currentOngkir.toLocaleString('id-ID')}" style="width:130px; text-align:right; padding:5px 9px; font-weight:700;">
                </div>
              ` : ''}
              <div class="cm-grand-total">
                <span>TOTAL TAGIHAN</span>
                <span id="cm-total-label" class="num">${formatRupiah(getTotalNetto())}</span>
              </div>
            </div>
          </section>

          <!-- KANAN: PEMBAYARAN -->
          <section class="cm-col cm-col--pay" aria-label="Metode pembayaran">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
              <span class="cdm-section-label">Pembayaran</span>
              <span style="font-size:11px; color:var(--text-mute);"><span class="shortcut-hint">F8</span> tunai &middot; <span class="shortcut-hint">Alt+⌫</span> hapus</span>
            </div>

            <div id="cm-error" class="inline-error" style="display:none; margin-bottom:8px;"></div>

            <div class="cm-cash-row">
              <div style="flex:1; min-width:0;">
                <input type="text" inputmode="numeric" id="cm-tunai" class="num cm-tunai-input" placeholder="Nominal tunai (F8)">
              </div>
              <button type="button" class="cm-btn-cash-add" data-cm-action="add-cash">+ Tunai</button>
              <button type="button" class="secondary cm-btn-exact" data-cm-action="exact-cash">Uang Pas</button>
            </div>

            <div class="cm-quick-cash">
              ${QUICK_CASH_VALUES.map(q => `
                <button type="button" class="quick-cash-btn" data-cm-action="quick-cash" data-amount="${q.value}">${escapeHtml(q.label)}</button>
              `).join('')}
            </div>

            ${methodButtons.length > 0 ? `
              <div class="cm-method-row">${methodButtons.join('')}</div>
            ` : ''}

            <div id="cm-pay-list" style="margin-bottom:8px;"></div>

            <div id="cm-status-due" class="pay-status pay-status--due cm-status-lg" style="display:none;">
              <span>Sisa Tagihan</span>
              <span id="cm-sisa-label" class="num">Rp 0</span>
            </div>
            <div id="cm-status-ok" class="pay-status pay-status--paid cm-status-lg" style="display:none;">
              <span id="cm-ok-title">Kembalian</span>
              <span id="cm-ok-value" class="num">Rp 0</span>
            </div>
          </section>
        </div>

        <div class="pos-modal-foot cm-foot">
          <div class="pos-modal-foot-left">
            ${isDelivery ? `
              <button type="button" class="cm-btn-pending" id="cm-btn-pending" data-cm-action="save-pending">
                Simpan Pending &amp; Invoice (Belum Bayar)
              </button>
            ` : `
              <button type="button" class="secondary" data-cm-close>Batal <span class="shortcut-hint">Esc</span></button>
            `}
          </div>
          <div class="pos-modal-foot-right">
            ${isDelivery ? `<button type="button" class="secondary" data-cm-close>Batal</button>` : ''}
            <button type="button" class="primary cm-btn-submit" id="cm-btn-submit" data-cm-action="submit">
              BAYAR &amp; SELESAI <span class="shortcut-hint shortcut-hint--invert">F12 / Ctrl+Enter</span>
            </button>
          </div>
        </div>
      </div>
    `;

    const inputDiskon = overlay.querySelector('#cm-diskon');
    const inputOngkir = overlay.querySelector('#cm-ongkir');
    const inputTunai = overlay.querySelector('#cm-tunai');

    bindNumericInput(inputDiskon);
    if (inputOngkir) bindNumericInput(inputOngkir);
    bindNumericInput(inputTunai);

    inputDiskon.addEventListener('input', () => {
      const val = readNumericInput(inputDiskon);
      currentDiskon = Number.isSafeInteger(val) && val >= 0 ? val : 0;
      refreshCheckoutTotals();
    });
    inputDiskon.addEventListener('focus', () => inputDiskon.select());

    if (inputOngkir) {
      inputOngkir.addEventListener('input', () => {
        const val = readNumericInput(inputOngkir);
        currentOngkir = Number.isSafeInteger(val) && val >= 0 ? val : 0;
        refreshCheckoutTotals();
      });
      inputOngkir.addEventListener('focus', () => inputOngkir.select());
    }

    inputTunai.addEventListener('input', () => {
      tunaiManualDirty = inputTunai.value.trim() !== '';
      refreshStatusBanner();
    });
    inputTunai.addEventListener('focus', () => inputTunai.select());
    inputTunai.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.ctrlKey) {
        e.preventDefault();
        addCashPayment();
      }
    });

    refreshCheckoutTotals();
    renderPayList();
    setTimeout(() => {
      inputTunai.focus();
      inputTunai.select();
    }, 0);
  }

  function showError(msg) {
    const el = overlay.querySelector('#cm-error');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
  }

  function clearError() {
    const el = overlay.querySelector('#cm-error');
    if (!el) return;
    el.textContent = '';
    el.style.display = 'none';
  }

  function setBusy(flag) {
    busy = flag;
    const btnSubmit = overlay.querySelector('#cm-btn-submit');
    const btnPending = overlay.querySelector('#cm-btn-pending');
    if (btnSubmit) btnSubmit.disabled = flag;
    if (btnPending) btnPending.disabled = flag;
  }

  function syncAutoTunai(totalNetto) {
    const inputTunai = overlay.querySelector('#cm-tunai');
    if (!inputTunai) return;
    const dibayar = pembayaranList.reduce((s, p) => s + p.jumlah, 0);
    const sisa = Math.max(0, totalNetto - dibayar);

    if (items.length === 0 || sisa <= 0) {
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

  function refreshStatusBanner() {
    const totalNetto = getTotalNetto();
    const statusDue = overlay.querySelector('#cm-status-due');
    const sisaLabel = overlay.querySelector('#cm-sisa-label');
    const statusOk = overlay.querySelector('#cm-status-ok');
    const okTitle = overlay.querySelector('#cm-ok-title');
    const okValue = overlay.querySelector('#cm-ok-value');
    const inputTunai = overlay.querySelector('#cm-tunai');
    if (!statusDue || !statusOk) return;

    if (items.length === 0 || totalNetto <= 0) {
      statusDue.style.display = 'none';
      statusOk.style.display = 'none';
      return;
    }

    const pendingCash = readNumericInput(inputTunai);
    const effective = resolveCheckoutPayments(pembayaranList, pendingCash, totalNetto);
    const dibayar = effective.reduce((s, p) => s + p.jumlah, 0);

    if (dibayar < totalNetto) {
      statusDue.style.display = 'flex';
      if (sisaLabel) sisaLabel.textContent = formatRupiah(totalNetto - dibayar);
      statusOk.style.display = 'none';
    } else {
      statusDue.style.display = 'none';
      const kembalian = hitungKembalianTunai(effective, totalNetto);
      statusOk.style.display = 'flex';
      if (kembalian > 0) {
        if (okTitle) okTitle.textContent = 'Kembalian';
        if (okValue) okValue.textContent = formatRupiah(kembalian);
      } else if (pembayaranList.length === 0) {
        if (okTitle) okTitle.textContent = 'Tunai Uang Pas';
        if (okValue) okValue.textContent = 'Siap BAYAR';
      } else {
        if (okTitle) okTitle.textContent = 'Pembayaran Lunas';
        if (okValue) okValue.textContent = 'Rp 0';
      }
    }
  }

  function refreshCheckoutTotals() {
    const totalNetto = getTotalNetto();
    const totalEl = overlay.querySelector('#cm-total-label');
    if (totalEl) totalEl.textContent = formatRupiah(totalNetto);
    syncAutoTunai(totalNetto);
    refreshStatusBanner();
  }

  function renderPayList() {
    const wrap = overlay.querySelector('#cm-pay-list');
    if (!wrap) return;
    if (pembayaranList.length === 0) {
      wrap.innerHTML = '';
      return;
    }
    wrap.innerHTML = `
      <div class="cm-pay-list">
        ${pembayaranList.map((p, i) => `
          <div class="cm-pay-item">
            <span style="font-weight:700; color:var(--text-soft);">${escapeHtml(capitalize(p.metode))}</span>
            <span class="num" style="font-weight:800; color:var(--text);">${formatRupiah(p.jumlah)}</span>
            <button type="button" class="btn-danger cm-pay-del" data-cm-action="remove-pay" data-index="${i}" title="Hapus pembayaran">&times;</button>
          </div>
        `).join('')}
      </div>
    `;
  }

  function addCashPayment() {
    const inputTunai = overlay.querySelector('#cm-tunai');
    const nominal = readNumericInput(inputTunai);
    if (!Number.isSafeInteger(nominal) || nominal <= 0) {
      showError('Isi nominal tunai terlebih dahulu');
      inputTunai?.focus();
      return;
    }
    if (getTotalNetto() <= 0) {
      showError('Total tagihan 0');
      return;
    }
    pembayaranList.push({ metode: 'tunai', jumlah: nominal });
    tunaiManualDirty = false;
    clearError();
    renderPayList();
    refreshCheckoutTotals();
    inputTunai?.focus();
  }

  function fillQuickCash(amount) {
    const inputTunai = overlay.querySelector('#cm-tunai');
    if (!inputTunai) return;
    const val = Number(amount);
    if (!Number.isSafeInteger(val) || val <= 0) return;
    inputTunai.value = val.toLocaleString('id-ID');
    tunaiManualDirty = true;
    clearError();
    refreshStatusBanner();
    inputTunai.focus();
  }

  function fillExactCash() {
    const inputTunai = overlay.querySelector('#cm-tunai');
    if (!inputTunai) return;
    const totalNetto = getTotalNetto();
    const dibayar = pembayaranList.reduce((s, p) => s + p.jumlah, 0);
    const sisa = Math.max(0, totalNetto - dibayar);
    if (sisa <= 0) {
      showError('Tagihan sudah lunas');
      return;
    }
    inputTunai.value = sisa.toLocaleString('id-ID');
    tunaiManualDirty = pembayaranList.length > 0;
    clearError();
    refreshStatusBanner();
    inputTunai.focus();
    inputTunai.select();
  }

  function addNonCashMethod(metode) {
    if (!nonTunaiSet.has(metode)) return;
    const totalNetto = getTotalNetto();
    if (totalNetto <= 0) {
      showError('Total tagihan 0');
      return;
    }
    const dibayar = pembayaranList.reduce((s, p) => s + p.jumlah, 0);
    const sisa = totalNetto - dibayar;
    if (sisa <= 0) {
      showError('Tagihan sudah lunas');
      return;
    }
    pembayaranList.push({ metode, jumlah: sisa });
    tunaiManualDirty = false;
    clearError();
    renderPayList();
    refreshCheckoutTotals();
  }

  function removePayment(index) {
    if (!pembayaranList[index]) return;
    pembayaranList.splice(index, 1);
    tunaiManualDirty = false;
    clearError();
    renderPayList();
    refreshCheckoutTotals();
  }

  async function savePendingDeliveryOrder() {
    if (busy || !isDelivery) return;
    const check = validateDeliveryInput({
      nama: deliveryForm?.nama,
      alamat: deliveryForm?.alamat,
      ongkir: currentOngkir
    });
    if (!check.ok) {
      showError(check.message || 'Data pelanggan & alamat pengiriman wajib diisi');
      return;
    }

    setBusy(true);
    try {
      const order = await buatPendingDelivery({
        items,
        diskonNota: currentDiskon,
        ongkir: currentOngkir,
        delivery: {
          customerId: deliveryForm?.customerId || null,
          nama: String(deliveryForm?.nama || '').trim(),
          telepon: String(deliveryForm?.telepon || '').trim(),
          alamat: String(deliveryForm?.alamat || '').trim(),
          kurir: String(deliveryForm?.kurir || 'Kurir Lokal').trim() || 'Kurir Lokal',
          resi: '',
          catatan: String(deliveryForm?.catatan || '').trim(),
          statusKirim: 'menunggu_bayar'
        },
        kasir: shiftAktif?.kasir || ''
      });

      if (typeof onPendingSaved === 'function') await onPendingSaved(order);
      closeModal();
      showToast(`Delivery order ${order?.noOrder || ''} disimpan pending`, 'success');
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
    const pendingCash = readNumericInput(overlay.querySelector('#cm-tunai'));
    const effectivePayments = resolveCheckoutPayments(pembayaranList, pendingCash, totalNetto);

    if (isDelivery) {
      const dv = validateDeliveryInput({
        nama: deliveryForm?.nama,
        alamat: deliveryForm?.alamat,
        ongkir: currentOngkir
      });
      if (!dv.ok) {
        showError(dv.message || 'Data pelanggan & alamat pengiriman belum lengkap');
        return;
      }
    }

    const v = validateCheckout(items, effectivePayments, totalNetto);
    if (!v.ok) {
      if (v.reason === 'keranjang-kosong') showError('Keranjang kosong');
      else if (v.reason === 'belum-bayar') showError('Belum ada pembayaran — isi tunai, QRIS, atau Transfer');
      else if (v.reason === 'kurang-bayar') showError(`Kurang bayar ${formatRupiah(v.kurang)}`);
      overlay.querySelector('#cm-tunai')?.focus();
      return;
    }

    setBusy(true);
    try {
      let deliveryToSave = null;
      if (isDelivery) {
        const customer = await upsertPelanggan({
          id: deliveryForm?.customerId || undefined,
          nama: deliveryForm.nama,
          telepon: deliveryForm.telepon || '',
          alamat: deliveryForm.alamat,
          catatan: deliveryForm.catatan || ''
        });
        deliveryToSave = {
          customerId: customer.id,
          nama: customer.nama,
          telepon: customer.telepon,
          alamat: customer.alamat,
          kurir: String(deliveryForm.kurir || 'Kurir Lokal').trim() || 'Kurir Lokal',
          resi: '',
          catatan: String(deliveryForm.catatan || '').trim(),
          statusKirim: 'diproses'
        };
      }

      const savedSale = await simpanPenjualan({
        shiftId: shiftAktif.id,
        items,
        diskonNota: currentDiskon,
        ongkir: isDelivery ? currentOngkir : 0,
        tipeOrder: isDelivery ? 'delivery' : 'walkin',
        delivery: deliveryToSave,
        pembayaran: effectivePayments,
        kasir: shiftAktif.kasir
      });

      completedSale = savedSale;
      if (typeof onComplete === 'function') {
        await onComplete(savedSale, { diskonNota: currentDiskon, ongkir: currentOngkir });
      }
      await renderDoneView(savedSale);
    } catch (err) {
      showError('Gagal menyimpan transaksi: ' + err.message);
      setBusy(false);
    }
  }

  // --- VIEW 2: TRANSAKSI SELESAI ---
  async function renderDoneView(sale) {
    view = 'done';
    const isSaleDelivery = sale?.tipeOrder === 'delivery' || Boolean(sale?.delivery?.nama);
    const noStruk = sale?.noStruk || sale?.noOrder || '-';
    const metodeLabel = (Array.isArray(sale?.pembayaran) ? sale.pembayaran : [])
      .map(p => capitalize(p.metode))
      .filter((v, i, arr) => v && arr.indexOf(v) === i)
      .join(' + ') || 'Tunai';
    const kembalian = Number(sale?.kembalian || 0);
    const totalNetto = Number(sale?.totalNetto || 0);

    overlay.innerHTML = `
      <div class="pos-modal pos-modal--done ${isSaleDelivery ? 'pos-modal--done-delivery' : ''}" data-modal-card>
        <div class="pos-modal-head cm-done-head">
          <div style="display:flex; align-items:center; gap:12px; min-width:0;">
            <div class="cm-done-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            </div>
            <div style="min-width:0;">
              <h2 id="cm-title" class="pos-modal-title">Transaksi Berhasil</h2>
              <div class="pos-modal-subtitle">No. Struk: <strong class="num">${escapeHtml(noStruk)}</strong> &middot; ${escapeHtml(metodeLabel)}</div>
            </div>
          </div>
          <button type="button" class="pos-modal-close" data-cm-close aria-label="Tutup">&times;</button>
        </div>

        <div class="pos-modal-body" style="display:flex; flex-direction:column; gap:12px;">
          <div class="cm-done-stats ${kembalian > 0 ? 'has-change' : ''}">
            <div class="cm-done-stat">
              <div class="kpi-label">Total Tagihan</div>
              <div class="cm-done-val num">${formatRupiah(totalNetto)}</div>
            </div>
            <div class="cm-done-stat">
              <div class="kpi-label">Metode Bayar</div>
              <div class="cm-done-val" style="font-size:18px;">${escapeHtml(metodeLabel)}</div>
            </div>
            ${kembalian > 0 ? `
              <div class="cm-done-stat cm-done-change">
                <div class="kpi-label" style="color:var(--ok-text);">KEMBALIAN</div>
                <div class="cm-done-change-val num">${formatRupiah(kembalian)}</div>
              </div>
            ` : ''}
          </div>

          <div id="cm-done-status" style="display:none;"></div>

          ${isSaleDelivery ? `
            <div class="cm-invoice-preview" data-cm-invoice-host></div>
          ` : ''}
        </div>

        <div class="pos-modal-foot cm-done-foot">
          ${isSaleDelivery ? `
            <button type="button" class="primary" data-cm-action="copy-invoice">
              Salin Invoice (Ctrl+V)
            </button>
            <button type="button" class="secondary" data-cm-action="download-invoice">
              Download PNG
            </button>
            <button type="button" class="secondary" data-cm-action="print-receipt">
              Cetak Struk <span class="shortcut-hint">F10 / Ctrl+P</span>
            </button>
            <button type="button" class="secondary" id="cm-btn-new-trx" data-cm-close>
              Transaksi Baru <span class="shortcut-hint">Enter / Esc</span>
            </button>
          ` : `
            <button type="button" class="secondary" data-cm-action="invoice-modal">
              Invoice PNG
            </button>
            <button type="button" class="secondary" id="cm-btn-print" data-cm-action="print-receipt">
              Cetak Struk <span class="shortcut-hint">F10 / Ctrl+P</span>
            </button>
            <button type="button" class="primary" id="cm-btn-new-trx" data-cm-close style="flex:1 1 200px;">
              Transaksi Baru <span class="shortcut-hint shortcut-hint--invert">Enter / Esc</span>
            </button>
          `}
        </div>
      </div>
    `;

    const statusEl = overlay.querySelector('#cm-done-status');

    if (isSaleDelivery) {
      try {
        let tokoValue = { nama: 'Toko Saya', alamat: '', telp: '', rekening: '' };
        const tokoMeta = await getByKey('meta', 'toko');
        if (tokoMeta?.value) tokoValue = { ...tokoValue, ...tokoMeta.value };
        const data = buildInvoiceData(sale, tokoValue);
        completedCanvas = renderInvoiceCanvas(data);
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
      overlay.querySelector('[data-cm-action="copy-invoice"]')?.focus();
    } else {
      showToast(`Transaksi ${noStruk} tersimpan`, 'success');
      try {
        await cetakStruk(sale);
        setStatusBanner(statusEl, 'Struk telah dikirim ke printer.', 'ok');
      } catch (err) {
        console.error('Cetak gagal:', err);
        setStatusBanner(statusEl, `Transaksi tersimpan, tapi cetak gagal (${err.message}). Gunakan tombol Cetak Ulang Struk.`, 'warn');
        const btnPrint = overlay.querySelector('#cm-btn-print');
        if (btnPrint) {
          btnPrint.innerHTML = 'Cetak Ulang Struk <span class="shortcut-hint">F10</span>';
          btnPrint.classList.add('cm-btn-reprint');
        }
      }
      overlay.querySelector('#cm-btn-new-trx')?.focus();
    }
  }

  async function handlePrintReceipt() {
    if (!completedSale) return;
    const statusEl = overlay.querySelector('#cm-done-status');
    try {
      await cetakStruk(completedSale);
      setStatusBanner(statusEl, 'Perintah cetak struk dikirim.', 'ok');
    } catch (err) {
      setStatusBanner(statusEl, `Gagal cetak struk: ${err.message}`, 'error');
    }
  }

  async function handleCopyInvoice() {
    if (!completedCanvas) return;
    const statusEl = overlay.querySelector('#cm-done-status');
    const btn = overlay.querySelector('[data-cm-action="copy-invoice"]');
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
    if (!completedCanvas || !completedSale) return;
    const statusEl = overlay.querySelector('#cm-done-status');
    const noDoc = completedSale.noStruk || completedSale.noOrder || 'invoice';
    const filename = `invoice-${sanitizeFilename(noDoc)}.png`;
    try {
      await downloadInvoiceImage(completedCanvas, filename);
      setStatusBanner(statusEl, `PNG berhasil diunduh: ${filename}`, 'ok');
    } catch (err) {
      setStatusBanner(statusEl, `Gagal download PNG: ${err.message}`, 'error');
    }
  }

  // --- EVENTS ---
  const onKeyDown = (e) => {
    if (view === 'done') {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeModal();
        return;
      }
      if (e.key === 'F10' || (e.ctrlKey && e.key.toLowerCase() === 'p')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        handlePrintReceipt();
        return;
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) {
        const activeBtn = document.activeElement?.closest?.('button[data-cm-action]');
        if (!activeBtn) {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeModal();
        }
      }
      return;
    }

    // View checkout
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeModal();
    } else if (e.key === 'F12' || (e.ctrlKey && e.key === 'Enter')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      submitCheckout();
    } else if (e.key === 'F8') {
      e.preventDefault();
      e.stopImmediatePropagation();
      const inputTunai = overlay.querySelector('#cm-tunai');
      inputTunai?.focus();
      inputTunai?.select();
    } else if (e.altKey && e.key.toLowerCase() === 'q') {
      e.preventDefault();
      e.stopImmediatePropagation();
      addNonCashMethod('qris');
    } else if (e.altKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      e.stopImmediatePropagation();
      addNonCashMethod('transfer');
    } else if (e.altKey && e.key === 'Backspace') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (pembayaranList.length > 0) removePayment(pembayaranList.length - 1);
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-cm-close]')) {
      closeModal();
      return;
    }
    const btn = e.target.closest('[data-cm-action]');
    if (!btn) return;
    const action = btn.dataset.cmAction;

    if (action === 'add-cash') addCashPayment();
    if (action === 'exact-cash') fillExactCash();
    if (action === 'quick-cash') fillQuickCash(btn.dataset.amount);
    if (action === 'pay-method') addNonCashMethod(btn.dataset.metode);
    if (action === 'remove-pay') removePayment(Number(btn.dataset.index));
    if (action === 'save-pending') savePendingDeliveryOrder();
    if (action === 'submit') submitCheckout();
    if (action === 'edit-delivery' && typeof onEditDelivery === 'function') {
      closeModal();
      onEditDelivery({ diskonNota: currentDiskon, ongkir: currentOngkir });
    }
    if (action === 'copy-invoice') handleCopyInvoice();
    if (action === 'download-invoice') handleDownloadInvoice();
    if (action === 'print-receipt') handlePrintReceipt();
    if (action === 'invoice-modal' && completedSale) {
      showInvoiceModal(completedSale, { onCetakStruk: () => cetakStruk(completedSale) });
    }
  });

  renderCheckoutView();
}
