// Modal Pop-up #1: Pelanggan & Pengiriman (OlseraPOS-style, lega & keyboard-first)
import { cariPelanggan } from '../services/customerService.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { validateDeliveryInput } from '../core/checkout.js';
import { escapeHtml } from './utils.js';

const MODAL_ID = 'customer-delivery-modal';

const KURIR_CHIPS = [
  'Kurir Lokal',
  'J&T',
  'JNE',
  'SiCepat',
  'GoSend',
  'Grab',
  'SPX'
];

const ONGKIR_CHIPS = [
  { label: 'Gratis', value: 0 },
  { label: '5rb', value: 5000 },
  { label: '10rb', value: 10000 },
  { label: '15rb', value: 15000 },
  { label: '20rb', value: 20000 },
  { label: '25rb', value: 25000 }
];

const MAX_RESULTS = 20;
const SEARCH_DEBOUNCE_MS = 100;

export function openCustomerDeliveryModal(initialData = {}, { onApply, onClear, onClose, focusField = 'search' } = {}) {
  document.getElementById(MODAL_ID)?.remove();

  const state = {
    customerId: initialData?.customerId || null,
    nama: String(initialData?.nama || ''),
    telepon: String(initialData?.telepon || ''),
    alamat: String(initialData?.alamat || ''),
    kurir: String(initialData?.kurir || 'Kurir Lokal'),
    catatan: String(initialData?.catatan || ''),
    ongkir: Number.isSafeInteger(Number(initialData?.ongkir)) && Number(initialData?.ongkir) >= 0
      ? Number(initialData.ongkir)
      : 0
  };

  const hasInitialData = Boolean(
    state.customerId ||
    state.nama.trim() ||
    state.telepon.trim() ||
    state.alamat.trim() ||
    state.catatan.trim() ||
    state.ongkir > 0
  );

  let searchResults = [];
  let activeIndex = -1;
  let searchSeq = 0;
  let debounceTimer = null;

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'cdm-title');

  overlay.innerHTML = `
    <div class="pos-modal pos-modal--delivery" data-modal-card>
      <div class="pos-modal-head">
        <div style="min-width:0;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <h2 id="cdm-title" class="pos-modal-title">Pelanggan &amp; Pengiriman</h2>
            <span id="cdm-saved-badge" class="badge badge-info" style="display:${state.customerId ? 'inline-block' : 'none'};">Tersimpan</span>
          </div>
          <div class="pos-modal-subtitle">Pilih pelanggan tersimpan atau isi data penerima, kurir, dan ongkir.</div>
        </div>
        <button type="button" class="pos-modal-close" data-cdm-close aria-label="Tutup">&times;</button>
      </div>

      <div class="pos-modal-body cdm-grid">
        <!-- PANEL KIRI: CARI PELANGGAN INSTAN -->
        <section class="cdm-panel cdm-panel--search" aria-label="Cari pelanggan">
          <div class="cdm-panel-head">
            <span class="cdm-section-label">Cari Pelanggan</span>
            <button type="button" class="secondary btn-sm" id="cdm-btn-new">+ Pelanggan Baru</button>
          </div>

          <div class="search-wrap" style="margin-bottom:6px;">
            <span class="search-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="8"></circle>
                <path d="m21 21-4.3-4.3"></path>
              </svg>
            </span>
            <input
              type="text"
              id="cdm-search"
              autocomplete="off"
              placeholder="Ketik nama, no. HP/WA, atau alamat…"
              style="width:100%; padding:9px 12px 9px 38px; font-size:13.5px;">
          </div>

          <div id="cdm-search-meta" class="cdm-search-meta">Memuat daftar pelanggan…</div>
          <div id="cdm-results" class="cdm-results" role="listbox" aria-label="Hasil pencarian pelanggan"></div>
        </section>

        <!-- PANEL KANAN: FORM PELANGGAN & PENGIRIMAN -->
        <section class="cdm-panel cdm-panel--form" aria-label="Form pengiriman">
          <div class="cdm-panel-head">
            <span class="cdm-section-label">Detail Penerima &amp; Ongkir</span>
          </div>

          <div id="cdm-error" class="inline-error" style="display:none; margin-bottom:10px;"></div>

          <div class="cdm-form-grid">
            <div>
              <label for="cdm-nama">Nama Pelanggan <span style="color:var(--danger);">*</span></label>
              <input type="text" id="cdm-nama" autocomplete="off" placeholder="Nama lengkap penerima" value="${escapeHtml(state.nama)}" style="width:100%;">
            </div>
            <div>
              <label for="cdm-telepon">No. HP / WA</label>
              <input type="text" id="cdm-telepon" autocomplete="off" placeholder="0812…" value="${escapeHtml(state.telepon)}" style="width:100%;">
            </div>
          </div>

          <div style="margin-top:9px;">
            <label for="cdm-alamat">Alamat Pengiriman <span style="color:var(--danger);">*</span></label>
            <textarea id="cdm-alamat" rows="3" placeholder="Jalan, RT/RW, patokan, kelurahan, kecamatan…" style="width:100%; resize:vertical;">${escapeHtml(state.alamat)}</textarea>
          </div>

          <div style="margin-top:9px;">
            <label for="cdm-kurir">Kurir / Ekspedisi</label>
            <input type="text" id="cdm-kurir" list="cdm-kurir-datalist" autocomplete="off" placeholder="Pilih atau ketik nama kurir" value="${escapeHtml(state.kurir)}" style="width:100%;">
            <datalist id="cdm-kurir-datalist">
              ${KURIR_CHIPS.map(k => `<option value="${escapeHtml(k)}"></option>`).join('')}
            </datalist>
            <div class="cdm-chip-row" id="cdm-kurir-chips">
              ${KURIR_CHIPS.map(k => `
                <button type="button" class="chip cdm-chip ${state.kurir.trim().toLowerCase() === k.toLowerCase() ? 'active' : ''}" data-kurir-chip="${escapeHtml(k)}">${escapeHtml(k)}</button>
              `).join('')}
            </div>
          </div>

          <div style="margin-top:9px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:4px;">
              <label for="cdm-ongkir" style="margin:0;">Ongkir (Rp)</label>
              <input type="text" inputmode="numeric" id="cdm-ongkir" class="num" value="${state.ongkir.toLocaleString('id-ID')}" style="width:150px; text-align:right; font-weight:700; padding:7px 10px;">
            </div>
            <div class="cdm-chip-row" id="cdm-ongkir-chips">
              ${ONGKIR_CHIPS.map(o => `
                <button type="button" class="chip cdm-chip ${state.ongkir === o.value ? 'active' : ''}" data-ongkir-chip="${o.value}">${escapeHtml(o.label)}</button>
              `).join('')}
            </div>
          </div>

          <div style="margin-top:9px;">
            <label for="cdm-catatan">Catatan Pengiriman <span style="font-weight:400; color:var(--text-mute);">(opsional)</span></label>
            <input type="text" id="cdm-catatan" placeholder="Mis. titip satpam, hubungi sebelum kirim…" value="${escapeHtml(state.catatan)}" style="width:100%;">
          </div>
        </section>
      </div>

      <div class="pos-modal-foot">
        <div class="pos-modal-foot-left">
          ${hasInitialData ? `<button type="button" class="secondary btn-danger" id="cdm-btn-clear">Kosongkan</button>` : ''}
        </div>
        <div class="pos-modal-foot-right">
          <button type="button" class="secondary" data-cdm-close>Batal <span class="shortcut-hint">Esc</span></button>
          <button type="button" class="primary" id="cdm-btn-apply">Simpan &amp; Pakai <span class="shortcut-hint shortcut-hint--invert">Ctrl+Enter</span></button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const searchInput = overlay.querySelector('#cdm-search');
  const searchMeta = overlay.querySelector('#cdm-search-meta');
  const resultsEl = overlay.querySelector('#cdm-results');
  const errorEl = overlay.querySelector('#cdm-error');
  const savedBadge = overlay.querySelector('#cdm-saved-badge');

  const inputNama = overlay.querySelector('#cdm-nama');
  const inputTelp = overlay.querySelector('#cdm-telepon');
  const inputAlamat = overlay.querySelector('#cdm-alamat');
  const inputKurir = overlay.querySelector('#cdm-kurir');
  const inputOngkir = overlay.querySelector('#cdm-ongkir');
  const inputCatatan = overlay.querySelector('#cdm-catatan');

  bindNumericInput(inputOngkir);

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

  const syncSavedBadge = () => {
    if (savedBadge) savedBadge.style.display = state.customerId ? 'inline-block' : 'none';
  };

  const syncKurirChips = () => {
    const val = inputKurir.value.trim().toLowerCase();
    overlay.querySelectorAll('[data-kurir-chip]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.kurirChip.toLowerCase() === val);
    });
  };

  const syncOngkirChips = () => {
    const raw = inputOngkir.value.replace(/\D/g, '');
    const val = raw === '' ? null : readNumericInput(inputOngkir);
    overlay.querySelectorAll('[data-ongkir-chip]').forEach((btn) => {
      btn.classList.toggle('active', val !== null && Number(btn.dataset.ongkirChip) === val);
    });
  };

  const renderResults = (query) => {
    if (searchResults.length === 0) {
      searchMeta.textContent = query
        ? `Tidak ada pelanggan cocok untuk "${query}"`
        : 'Belum ada data pelanggan tersimpan';
      resultsEl.innerHTML = `
        <div class="cdm-empty">
          ${query ? 'Tidak ditemukan. Klik <strong>+ Pelanggan Baru</strong> atau isi form di kanan.' : 'Data pelanggan yang pernah dipakai atau diimport akan muncul di sini.'}
        </div>
      `;
      return;
    }

    searchMeta.textContent = query
      ? `Menampilkan ${searchResults.length} hasil teratas (↑↓ pilih, Enter pakai)`
      : `${searchResults.length} pelanggan terbaru (ketik untuk mencari)`;

    resultsEl.innerHTML = searchResults.map((c, i) => {
      const isSelected = state.customerId && c.id === state.customerId;
      const isActive = i === activeIndex;
      const alamatText = String(c.alamat || '').trim();
      const catatanText = String(c.catatan || '').trim();
      return `
        <div
          class="cdm-result-item ${isActive ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}"
          role="option"
          aria-selected="${isSelected ? 'true' : 'false'}"
          data-cdm-index="${i}">
          <div class="cdm-result-top">
            <span class="cdm-result-name">${escapeHtml(c.nama || '-')}</span>
            ${catatanText ? `<span class="cdm-result-tag">${escapeHtml(catatanText)}</span>` : ''}
          </div>
          <div class="cdm-result-meta">
            <span>${escapeHtml(c.telepon || 'Tanpa HP')}</span>
            ${alamatText && alamatText !== '-' ? `<span class="cdm-result-alamat">${escapeHtml(alamatText)}</span>` : ''}
          </div>
        </div>
      `;
    }).join('');
  };

  const runSearch = async (query) => {
    const seq = ++searchSeq;
    try {
      const rows = await cariPelanggan(query, MAX_RESULTS);
      if (seq !== searchSeq) return;
      searchResults = rows;
      activeIndex = rows.length > 0 && query.trim() ? 0 : -1;
      renderResults(query.trim());
    } catch (err) {
      if (seq !== searchSeq) return;
      searchMeta.textContent = 'Gagal memuat pelanggan: ' + err.message;
      resultsEl.innerHTML = '';
    }
  };

  const selectCustomer = (customer) => {
    if (!customer) return;
    state.customerId = customer.id || null;
    state.nama = String(customer.nama || '');
    state.telepon = String(customer.telepon || '');
    state.alamat = String(customer.alamat || '');
    if (customer.catatan && !inputCatatan.value.trim()) {
      state.catatan = String(customer.catatan);
      inputCatatan.value = state.catatan;
    }

    inputNama.value = state.nama;
    inputTelp.value = state.telepon;
    inputAlamat.value = state.alamat;
    syncSavedBadge();
    clearError();
    renderResults(searchInput.value.trim());

    // Jika alamat masih kosong atau placeholder '-', arahkan fokus ke alamat
    if (!state.alamat.trim() || state.alamat.trim() === '-') {
      inputAlamat.focus();
      inputAlamat.select();
    } else {
      inputOngkir.focus();
      inputOngkir.select();
    }
  };

  const closeModal = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    if (typeof onClose === 'function') onClose();
  };

  const applyAndClose = () => {
    const nama = inputNama.value.trim();
    const telepon = inputTelp.value.trim();
    const alamat = inputAlamat.value.trim();
    const kurir = inputKurir.value.trim() || 'Kurir Lokal';
    const catatan = inputCatatan.value.trim();
    const ongkir = readNumericInput(inputOngkir);

    const check = validateDeliveryInput({ nama, alamat, ongkir });
    if (!check.ok) {
      showError(check.message || 'Data pelanggan belum lengkap');
      if (check.reason === 'alamat-kosong') inputAlamat.focus();
      else if (check.reason === 'ongkir-invalid') {
        inputOngkir.focus();
        inputOngkir.select();
      } else {
        inputNama.focus();
      }
      return;
    }

    const payload = {
      customerId: state.customerId || null,
      nama,
      telepon,
      alamat,
      kurir,
      catatan,
      ongkir
    };

    closeModal();
    if (typeof onApply === 'function') onApply(payload);
  };

  const moveActive = (delta) => {
    if (searchResults.length === 0) return;
    activeIndex = (activeIndex + delta + searchResults.length) % searchResults.length;
    const items = resultsEl.querySelectorAll('.cdm-result-item');
    items.forEach((el, i) => el.classList.toggle('is-active', i === activeIndex));
    items[activeIndex]?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape' || e.key === 'F3') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeModal();
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      e.stopImmediatePropagation();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      e.stopImmediatePropagation();
      applyAndClose();
      return;
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  searchInput.addEventListener('input', () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    const q = searchInput.value;
    debounceTimer = setTimeout(() => runSearch(q), SEARCH_DEBOUNCE_MS);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveActive(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveActive(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIndex >= 0 && searchResults[activeIndex]) {
        selectCustomer(searchResults[activeIndex]);
      } else if (searchResults.length > 0 && searchInput.value.trim()) {
        selectCustomer(searchResults[0]);
      }
    }
  });

  resultsEl.addEventListener('click', (e) => {
    const item = e.target.closest('[data-cdm-index]');
    if (!item) return;
    const idx = Number(item.dataset.cdmIndex);
    if (searchResults[idx]) selectCustomer(searchResults[idx]);
  });

  // Edit manual pada nama wajib mereset customerId agar tidak menimpa record pelanggan lain
  inputNama.addEventListener('input', () => {
    if (state.customerId) {
      state.customerId = null;
      syncSavedBadge();
      renderResults(searchInput.value.trim());
    }
    clearError();
  });

  inputAlamat.addEventListener('input', clearError);
  inputKurir.addEventListener('input', syncKurirChips);
  const onOngkirInputChange = () => {
    clearError();
    syncOngkirChips();
  };
  inputOngkir.addEventListener('input', onOngkirInputChange);
  inputOngkir.addEventListener('change', onOngkirInputChange);
  inputOngkir.addEventListener('keyup', syncOngkirChips);
  inputOngkir.addEventListener('focus', () => inputOngkir.select());

  overlay.querySelector('#cdm-kurir-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kurir-chip]');
    if (!btn) return;
    inputKurir.value = btn.dataset.kurirChip;
    syncKurirChips();
  });

  overlay.querySelector('#cdm-ongkir-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ongkir-chip]');
    if (!btn) return;
    const val = Number(btn.dataset.ongkirChip) || 0;
    inputOngkir.value = val.toLocaleString('id-ID');
    clearError();
    syncOngkirChips();
  });

  overlay.querySelector('#cdm-btn-new').addEventListener('click', () => {
    state.customerId = null;
    inputNama.value = searchInput.value.trim() && !/^\d+$/.test(searchInput.value.trim())
      ? searchInput.value.trim()
      : '';
    inputTelp.value = /^\d{3,}$/.test(searchInput.value.replace(/[\s\-+()]/g, ''))
      ? searchInput.value.trim()
      : '';
    inputAlamat.value = '';
    inputCatatan.value = '';
    syncSavedBadge();
    clearError();
    renderResults(searchInput.value.trim());
    inputNama.focus();
  });

  overlay.querySelector('#cdm-btn-apply').addEventListener('click', applyAndClose);

  const btnClear = overlay.querySelector('#cdm-btn-clear');
  if (btnClear) {
    btnClear.addEventListener('click', () => {
      closeModal();
      if (typeof onClear === 'function') onClear();
    });
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-cdm-close]')) {
      closeModal();
    }
  });

  syncKurirChips();
  syncOngkirChips();
  runSearch('');
  if (focusField === 'ongkir' && state.nama.trim()) {
    inputOngkir.focus();
    inputOngkir.select();
  } else {
    searchInput.focus();
  }
}
