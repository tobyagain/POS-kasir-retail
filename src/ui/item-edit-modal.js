// Modal Pop-up Edit Item Keranjang (Qty, Harga Satuan, Diskon Item, Hapus)
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { resolveHargaProduk } from '../core/wholesale.js';
import { escapeHtml, formatRupiah } from './utils.js';

const MODAL_ID = 'item-edit-modal';

export function openItemEditModal(item, { onSave, onDelete, produk = null } = {}) {
  if (!item) return;
  document.getElementById(MODAL_ID)?.remove();

  let qty = Math.max(1, Math.floor(Number(item.qty) || 1));
  let hargaTouched = Boolean(item.hargaManual);
  const initialHarga = Math.max(0, Math.floor(Number(item.hargaJualSnapshot) || 0));
  const initialDiskon = Math.max(0, Math.floor(Number(item.diskonItem) || 0));
  const hppRef = Number(item.hppSnapshot);

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'iem-title');

  overlay.innerHTML = `
    <div class="pos-modal pos-modal--item-edit" data-modal-card>
      <div class="pos-modal-head">
        <div style="min-width:0;">
          <h2 id="iem-title" class="pos-modal-title">${escapeHtml(item.nama || 'Edit Item')}</h2>
          <div class="pos-modal-subtitle">
            ${Number.isFinite(hppRef) && hppRef > 0
              ? `HPP referensi: <span class="num">${escapeHtml(formatRupiah(hppRef))}</span>`
              : 'Ubah jumlah, harga satuan, atau diskon item.'}
          </div>
        </div>
        <button type="button" class="pos-modal-close" data-iem-close aria-label="Tutup">&times;</button>
      </div>

      <div class="pos-modal-body iem-body">
        <div id="iem-error" class="inline-error" style="display:none;"></div>

        <div class="iem-field">
          <label for="iem-qty">Qty</label>
          <div class="iem-qty-row">
            <button type="button" class="secondary iem-qty-btn" data-iem-action="qty-minus" aria-label="Kurangi qty">&minus;</button>
            <input type="text" inputmode="numeric" id="iem-qty" class="num iem-qty-input" value="${qty.toLocaleString('id-ID')}">
            <button type="button" class="secondary iem-qty-btn" data-iem-action="qty-plus" aria-label="Tambah qty">+</button>
          </div>
        </div>

        <div class="iem-grid-2">
          <div class="iem-field">
            <label for="iem-harga">Harga Satuan (Rp)</label>
            <input type="text" inputmode="numeric" id="iem-harga" class="num iem-input" value="${initialHarga.toLocaleString('id-ID')}">
          </div>
          <div class="iem-field">
            <label for="iem-diskon">Diskon Item (Rp)</label>
            <input type="text" inputmode="numeric" id="iem-diskon" class="num iem-input" value="${initialDiskon.toLocaleString('id-ID')}">
          </div>
        </div>

        <div class="iem-subtotal-box">
          <span class="iem-subtotal-label">Subtotal Item</span>
          <span id="iem-subtotal" class="num iem-subtotal-val">${formatRupiah(Math.max(0, qty * initialHarga - initialDiskon))}</span>
        </div>
      </div>

      <div class="pos-modal-foot iem-foot">
        <div class="pos-modal-foot-left">
          <button type="button" class="secondary btn-danger" data-iem-action="delete">Hapus Item</button>
        </div>
        <div class="pos-modal-foot-right">
          <button type="button" class="secondary" data-iem-close>Batal <span class="shortcut-hint">Esc</span></button>
          <button type="button" class="primary" data-iem-action="save">Simpan <span class="shortcut-hint shortcut-hint--invert">Enter</span></button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const errorEl = overlay.querySelector('#iem-error');
  const inputQty = overlay.querySelector('#iem-qty');
  const inputHarga = overlay.querySelector('#iem-harga');
  const inputDiskon = overlay.querySelector('#iem-diskon');
  const subtotalEl = overlay.querySelector('#iem-subtotal');

  bindNumericInput(inputQty);
  bindNumericInput(inputHarga);
  bindNumericInput(inputDiskon);

  const showError = (msg) => {
    if (!errorEl) return;
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
  };

  const clearError = () => {
    if (!errorEl) return;
    errorEl.textContent = '';
    errorEl.style.display = 'none';
  };

  const readValues = () => ({
    qty: readNumericInput(inputQty),
    harga: readNumericInput(inputHarga),
    diskon: readNumericInput(inputDiskon)
  });

  const updatePreview = ({ qtyChanged = false } = {}) => {
    let v = readValues();
    if (qtyChanged && !hargaTouched && produk) {
      const resolved = resolveHargaProduk(produk, Math.max(1, v.qty));
      inputHarga.value = resolved.harga.toLocaleString('id-ID');
      v = readValues();
    }
    const bruto = Math.max(0, v.qty) * Math.max(0, v.harga);
    const netto = Math.max(0, bruto - Math.max(0, v.diskon));
    if (subtotalEl) subtotalEl.textContent = formatRupiah(netto);
    if (v.diskon > bruto && bruto > 0) {
      showError('Diskon item melebihi subtotal item');
    } else {
      clearError();
    }
  };

  const closeModal = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
  };

  const saveAndClose = () => {
    const v = readValues();
    if (!Number.isSafeInteger(v.qty) || v.qty < 1) {
      showError('Qty minimal 1');
      inputQty.focus();
      inputQty.select();
      return;
    }
    if (!Number.isSafeInteger(v.harga) || v.harga < 0) {
      showError('Harga satuan tidak valid');
      inputHarga.focus();
      inputHarga.select();
      return;
    }
    const bruto = v.qty * v.harga;
    if (!Number.isSafeInteger(v.diskon) || v.diskon < 0) {
      showError('Diskon item tidak valid');
      inputDiskon.focus();
      inputDiskon.select();
      return;
    }
    if (v.diskon > bruto) {
      showError('Diskon item melebihi subtotal item');
      inputDiskon.focus();
      inputDiskon.select();
      return;
    }

    closeModal();
    if (typeof onSave === 'function') {
      onSave({
        qty: v.qty,
        harga: v.harga,
        diskon: v.diskon,
        hargaTouched
      });
    }
  };

  const adjustQty = (delta) => {
    const current = Math.max(1, readNumericInput(inputQty) || 1);
    const next = Math.max(1, current + delta);
    inputQty.value = next.toLocaleString('id-ID');
    updatePreview({ qtyChanged: true });
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeModal();
      return;
    }
    if (e.key === 'Enter' && !e.altKey) {
      const btn = document.activeElement?.closest?.('button[data-iem-action], button[data-iem-close]');
      if (btn && btn.dataset.iemAction !== 'save') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      saveAndClose();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  inputQty.addEventListener('input', () => updatePreview({ qtyChanged: true }));
  inputHarga.addEventListener('input', () => {
    hargaTouched = true;
    updatePreview();
  });
  inputDiskon.addEventListener('input', () => updatePreview());
  [inputQty, inputHarga, inputDiskon].forEach((el) => {
    el.addEventListener('focus', () => el.select());
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-iem-close]')) {
      closeModal();
      return;
    }
    const btn = e.target.closest('[data-iem-action]');
    if (!btn) return;
    const action = btn.dataset.iemAction;
    if (action === 'qty-minus') adjustQty(-1);
    if (action === 'qty-plus') adjustQty(1);
    if (action === 'save') saveAndClose();
    if (action === 'delete') {
      closeModal();
      if (typeof onDelete === 'function') onDelete();
    }
  });

  setTimeout(() => {
    inputQty.focus();
    inputQty.select();
  }, 0);
}
