// UI Barang Masuk — Riwayat expandable detail nota & live preview HPP baru
import { simpanBarangMasuk, listBarangMasuk, koreksiBarangMasuk } from '../services/purchaseService.js';
import { listProduk } from '../services/productService.js';
import { hitungHppBaru, hitungKoreksiPembelian } from '../core/hpp.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { escapeHtml, formatRupiah, formatTanggalPendek, showToast } from './utils.js';

const KOREKSI_MODAL_ID = 'koreksi-bm-modal';

let purchaseList = [];
let produkOptions = [];
let itemsCart = [];
let selectedProdukId = '';
let savingInProgress = false;

function bindBmPanelDelegation() {
  const panel = document.querySelector('[data-panel="barang-masuk"]');
  if (!panel || panel.dataset.bmBound === '1') return;
  panel.dataset.bmBound = '1';

  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action-bm]');
    if (!btn) return;
    if (btn.dataset.actionBm === 'toggle-detail') {
      const id = btn.dataset.id;
      const detailRow = panel.querySelector(`[data-bm-detail="${CSS.escape(id)}"]`);
      if (detailRow) {
        const open = detailRow.style.display !== 'none';
        detailRow.style.display = open ? 'none' : '';
        btn.textContent = open ? 'Detail' : 'Tutup';
      }
    }
    if (btn.dataset.actionBm === 'koreksi') {
      openKoreksiModal(btn.dataset.id);
    }
  });
}

export async function initBarangMasukUI() {
  bindBmPanelDelegation();
  await renderList();
}

async function renderList() {
  purchaseList = await listBarangMasuk();

  const container = document.querySelector('[data-panel="barang-masuk"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div>
          <h2 class="page-title">Riwayat Barang Masuk (${purchaseList.length})</h2>
          <div class="page-subtitle">Pembelian stok &amp; update HPP rata-rata bergerak otomatis</div>
        </div>
        <button class="primary" data-action-global="show-form-barang-masuk">+ Input Barang Masuk</button>
      </div>

      <div class="page-scroll">
        ${purchaseList.length === 0 ? `
          <div class="card text-center" style="padding:3rem; color:var(--text-soft);">
            <h3 style="color:var(--text-mute); margin-bottom:0.5rem;">Belum Ada Data Barang Masuk</h3>
            <p>Klik "Input Barang Masuk" untuk mencatat pembelian stok.</p>
          </div>
        ` : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>No. Nota</th>
                  <th>Tanggal</th>
                  <th>Supplier</th>
                  <th class="text-right">Item</th>
                  <th class="text-right">Total</th>
                  <th>Aksi</th>
                </tr>
              </thead>
              <tbody>
                ${purchaseList.map(p => {
                  const koreksiHist = Array.isArray(p.riwayatKoreksi) ? p.riwayatKoreksi : [];
                  const lastKor = koreksiHist[koreksiHist.length - 1] || null;
                  return `
                  <tr>
                    <td>
                      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <span class="badge badge-info">${escapeHtml(p.noNota)}</span>
                        ${koreksiHist.length > 0 ? `<span class="badge badge-warning" title="Terakhir: ${escapeHtml(lastKor?.noKoreksi || '')}">Dikoreksi ${koreksiHist.length}x</span>` : ''}
                      </div>
                    </td>
                    <td style="color:var(--text-soft);">${formatTanggalPendek(p.tanggal)}</td>
                    <td style="font-weight:600; color:var(--text);">${escapeHtml(p.supplier)}</td>
                    <td class="text-right" style="color:var(--text-soft);">${p.items.length} item</td>
                    <td class="text-right font-bold" style="color:var(--ok);">${formatRupiah(p.total)}</td>
                    <td>
                      <div style="display:flex; gap:6px; white-space:nowrap;">
                        <button class="secondary btn-sm" data-action-bm="toggle-detail" data-id="${escapeHtml(p.id)}">Detail</button>
                        <button class="secondary btn-sm" data-action-bm="koreksi" data-id="${escapeHtml(p.id)}">Koreksi</button>
                      </div>
                    </td>
                  </tr>
                  <tr data-bm-detail="${escapeHtml(p.id)}" style="display:none; background:var(--surface-2);">
                    <td colspan="6" style="padding:12px 16px;">
                      ${p.catatan ? `<div style="font-size:12px; color:var(--text-soft); margin-bottom:8px;">Catatan: ${escapeHtml(p.catatan)}</div>` : ''}
                      <div style="max-height:240px; overflow-y:auto; border:1px solid var(--border); border-radius:8px;">
                        <table style="font-size:12.5px; margin:0;">
                          <thead>
                            <tr>
                              <th>Produk</th>
                              <th class="text-right">Qty</th>
                              <th class="text-right">Harga Beli</th>
                              <th class="text-right">Subtotal</th>
                            </tr>
                          </thead>
                          <tbody>
                            ${(p.items || []).map(it => `
                              <tr>
                                <td style="font-weight:600;">${escapeHtml(it.nama)}</td>
                                <td class="text-right">${it.qty}</td>
                                <td class="text-right">${formatRupiah(it.hargaBeli)}</td>
                                <td class="text-right font-bold">${formatRupiah(it.subtotal)}</td>
                              </tr>
                            `).join('')}
                          </tbody>
                        </table>
                      </div>
                      ${koreksiHist.length > 0 ? `
                        <div style="margin-top:8px; font-size:12px; color:var(--text-soft);">
                          <strong>Riwayat Koreksi:</strong>
                          ${koreksiHist.map(k => `<span class="badge badge-warning" style="margin-left:4px;">${escapeHtml(k.noKoreksi)} (${formatTanggalPendek(k.tanggal)})${k.alasan ? ` - ${escapeHtml(k.alasan)}` : ''}</span>`).join('')}
                        </div>
                      ` : ''}
                    </td>
                  </tr>
                `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    </div>
  `;
}

window.showFormBarangMasuk = async () => {
  produkOptions = await listProduk({ aktif: true });
  itemsCart = [];
  selectedProdukId = '';

  const container = document.querySelector('[data-panel="barang-masuk"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header" style="justify-content:flex-start;">
        <button class="secondary" data-action-global="back-barang-masuk">← Kembali</button>
        <div>
          <h2 class="page-title">Input Barang Masuk</h2>
          <div class="page-subtitle">Stok bertambah dan HPP dihitung ulang otomatis (moving average)</div>
        </div>
      </div>

      <div class="page-scroll">
        <div class="split-aside-right">
          <div class="card">
            <h3 class="card-title">Info Pembelian</h3>
            <div class="mb-1">
              <label>Supplier <span class="text-red">*</span></label>
              <input type="text" id="bm-supplier" required placeholder="Nama supplier / toko kulakan" style="width:100%;">
            </div>
            <div class="mb-1">
              <label>Catatan</label>
              <textarea id="bm-catatan" rows="2" placeholder="Opsional (mis. nomor nota supplier)" style="width:100%;"></textarea>
            </div>

            <hr style="margin:1.15rem 0; border:none; border-top:1px solid var(--border);">

            <h3 class="card-title">Tambah Item</h3>
            <div style="display:grid; grid-template-columns:2fr 1fr 1fr; gap:8px; margin-bottom:10px;">
              <div>
                <label>Cari Produk <span class="text-red">*</span></label>
                <input type="text" id="bm-cari-produk" placeholder="Ketik nama atau scan SKU" autocomplete="off" style="width:100%;">
                <div id="bm-hasil-cari" style="position:relative;"></div>
                <div id="bm-produk-terpilih" style="margin-top:6px; font-size:12px; color:var(--accent-text);"></div>
              </div>
              <div>
                <label>Qty <span class="text-red">*</span></label>
                <input type="text" inputmode="numeric" id="bm-qty" class="num" placeholder="0" style="width:100%; text-align:right;">
              </div>
              <div>
                <label>Harga Beli / Unit <span class="text-red">*</span></label>
                <input type="text" inputmode="numeric" id="bm-harga" class="num" placeholder="0" style="width:100%; text-align:right;">
              </div>
            </div>
            <div id="bm-hpp-preview" style="display:none; font-size:12px; margin-bottom:10px;" class="notice-info"></div>
            <button class="primary" data-action-global="tambah-item-bm" style="width:100%;">+ Tambah ke List</button>
          </div>

          <div>
            <div class="card mb-2">
              <h3 class="card-title">Daftar Item</h3>
              <div id="bm-cart-content"></div>
            </div>

            <div class="card" style="background:var(--ok-soft); border:1.5px solid var(--ok-border);">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem;">
                <span style="font-weight:700; color:var(--ok-text);">TOTAL PEMBELIAN</span>
                <span id="bm-label-total" class="num" style="font-size:24px; font-weight:800; color:var(--ok-text);">Rp 0</span>
              </div>
              <button id="bm-btn-simpan" data-action-global="simpan-barang-masuk" class="primary" style="width:100%; padding:13px; font-size:15px;">Simpan Barang Masuk</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const hasilCari = container.querySelector('#bm-hasil-cari');
  const qtyInput = container.querySelector('#bm-qty');
  const hargaInput = container.querySelector('#bm-harga');
  const cariInput = container.querySelector('#bm-cari-produk');
  bindNumericInput(qtyInput);
  bindNumericInput(hargaInput);

  const SEARCH_LIMIT = 50;
  let searchDebounceTimer = null;

  const renderHasilCari = (query) => {
    const q = query.trim().toLowerCase();
    if (!q) {
      hasilCari.innerHTML = '';
      return;
    }
    const matches = produkOptions.filter(p =>
      p.nama.toLowerCase().includes(q) || (p.barcode || '').toLowerCase().includes(q)
    );
    const shown = matches.slice(0, SEARCH_LIMIT);
    const infoHtml = matches.length > SEARCH_LIMIT
      ? `<div style="padding:6px 10px; font-size:11.5px; color:var(--text-mute); background:var(--surface-2); border:1px solid var(--border); border-top:none;">Menampilkan ${shown.length} dari ${matches.length} produk cocok — ketik lebih spesifik</div>`
      : '';
    hasilCari.innerHTML = shown.map(p =>
      `<button type="button" data-produk-id="${escapeHtml(p.id)}" style="display:block; width:100%; text-align:left; padding:8px 10px; border:1px solid var(--border); background:var(--surface); cursor:pointer; color:var(--text); font-size:13px;">${escapeHtml(p.nama)}${p.barcode ? ` — <span class="mono-code">${escapeHtml(p.barcode)}</span>` : ''}</button>`
    ).join('') + infoHtml;
  };

  const updateHppPreview = () => {
    const prevEl = container.querySelector('#bm-hpp-preview');
    if (!prevEl) return;
    const produk = produkOptions.find(p => p.id === selectedProdukId);
    const qty = readNumericInput(qtyInput);
    const harga = readNumericInput(hargaInput);
    if (!produk || !Number.isSafeInteger(qty) || qty <= 0 || !Number.isSafeInteger(harga) || harga < 0) {
      prevEl.style.display = 'none';
      return;
    }
    const { stokBaru, hppBaru } = hitungHppBaru({
      stokLama: produk.stok,
      hppLama: produk.hpp,
      qtyMasuk: qty,
      hargaBeli: harga
    });
    prevEl.style.display = 'block';
    prevEl.innerHTML = `Estimasi setelah simpan: Stok <strong>${produk.stok} → ${stokBaru}</strong> · HPP <strong>${formatRupiah(produk.hpp)} → ${formatRupiah(hppBaru)}</strong>`;
  };

  cariInput.addEventListener('input', () => {
    clearTimeout(searchDebounceTimer);
    const val = cariInput.value;
    searchDebounceTimer = setTimeout(() => renderHasilCari(val), 120);
  });
  cariInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchDebounceTimer);
      const q = cariInput.value.trim();
      const exact = produkOptions.find(p => p.barcode === q);
      if (exact) { pilihProduk(exact); return; }
      const first = produkOptions.find(p =>
        p.nama.toLowerCase().includes(q.toLowerCase()) || (p.barcode || '').toLowerCase().includes(q.toLowerCase())
      );
      if (first) pilihProduk(first);
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      clearTimeout(searchDebounceTimer);
      cariInput.value = '';
      hasilCari.innerHTML = '';
    }
  });

  hasilCari.addEventListener('click', (e) => {
    const id = e.target.closest('[data-produk-id]')?.dataset.produkId;
    const produk = produkOptions.find(p => p.id === id);
    if (produk) pilihProduk(produk);
  });

  function pilihProduk(produk) {
    selectedProdukId = produk.id;
    cariInput.value = produk.nama;
    hasilCari.innerHTML = '';
    const hppNum = Number(produk.hpp) || 0;
    hargaInput.value = hppNum > 1 ? hppNum.toLocaleString('id-ID') : '';
    container.querySelector('#bm-produk-terpilih').textContent =
      `Stok saat ini: ${produk.stok} ${produk.satuan} · HPP: ${formatRupiah(produk.hpp)}${hppNum > 1 ? ' (harga beli terisi otomatis)' : ''}`;
    updateHppPreview();
    qtyInput.focus();
  }

  qtyInput.addEventListener('input', updateHppPreview);
  hargaInput.addEventListener('input', updateHppPreview);
  hargaInput.addEventListener('focus', () => hargaInput.select());

  qtyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      hargaInput.focus();
      hargaInput.select();
    }
  });

  hargaInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      window.tambahItem();
    }
  });

  renderCart();
};

window.tambahItem = () => {
  const panel = document.querySelector('[data-panel="barang-masuk"]');
  const qtyInput = panel.querySelector('#bm-qty');
  const hargaInput = panel.querySelector('#bm-harga');
  const cariInput = panel.querySelector('#bm-cari-produk');

  const qty = readNumericInput(qtyInput);
  const hargaBeli = readNumericInput(hargaInput);

  if (!selectedProdukId) {
    showToast('Pilih produk terlebih dahulu', 'warn');
    cariInput?.focus();
    return;
  }
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    showToast('Isi qty > 0', 'warn');
    qtyInput?.focus();
    return;
  }
  if (!Number.isSafeInteger(hargaBeli) || hargaBeli < 0) {
    showToast('Isi harga beli valid', 'warn');
    hargaInput?.focus();
    return;
  }

  const produk = produkOptions.find(p => p.id === selectedProdukId);
  if (!produk) return;

  itemsCart.push({
    produkId: produk.id,
    nama: produk.nama,
    qty,
    hargaBeli,
    subtotal: qty * hargaBeli
  });

  selectedProdukId = '';
  cariInput.value = '';
  qtyInput.value = '';
  hargaInput.value = '';
  const selectedLabel = panel.querySelector('#bm-produk-terpilih');
  if (selectedLabel) selectedLabel.textContent = '';
  const prevEl = panel.querySelector('#bm-hpp-preview');
  if (prevEl) prevEl.style.display = 'none';
  cariInput?.focus();

  renderCart();
};

window.hapusItemBarangMasuk = (index) => {
  itemsCart.splice(index, 1);
  renderCart();
};

function renderCart() {
  const panel = document.querySelector('[data-panel="barang-masuk"]');
  const container = panel?.querySelector('#bm-cart-content');
  const totalLabel = panel?.querySelector('#bm-label-total');
  if (!container) return;

  if (itemsCart.length === 0) {
    container.innerHTML = '<div class="text-center text-gray" style="padding:2rem;">Belum ada item</div>';
  } else {
    container.innerHTML = itemsCart.map((it, i) => `
      <div style="border:1px solid var(--border); border-radius:8px; padding:10px; margin-bottom:8px; background:var(--surface-2);">
        <div style="display:flex; justify-content:space-between; align-items:start; margin-bottom:6px;">
          <div style="flex:1;">
            <div style="font-weight:700; font-size:13.5px; color:var(--text);">${escapeHtml(it.nama)}</div>
            <div class="num" style="font-size:12px; color:var(--text-soft);">${it.qty} × ${formatRupiah(it.hargaBeli)}</div>
          </div>
          <div class="num" style="font-weight:700; color:var(--ok);">${formatRupiah(it.subtotal)}</div>
        </div>
        <button data-action-global="hapus-item-bm" data-value="${i}" class="secondary btn-danger btn-sm" style="padding:3px 9px; font-size:11px;">Hapus</button>
      </div>
    `).join('');
  }

  const total = itemsCart.reduce((sum, it) => sum + it.subtotal, 0);
  if (totalLabel) {
    totalLabel.textContent = formatRupiah(total);
    totalLabel.style.color = total > 0 ? '#065f46' : 'var(--text-soft)';
  }
}

window.simpanBarangMasuk = async () => {
  if (savingInProgress) return;
  const panel = document.querySelector('[data-panel="barang-masuk"]');
  const supplier = panel.querySelector('#bm-supplier').value.trim();
  const catatan = panel.querySelector('#bm-catatan').value.trim();
  const btn = panel.querySelector('#bm-btn-simpan');

  if (!supplier) {
    showToast('Isi nama supplier', 'warn');
    panel.querySelector('#bm-supplier').focus();
    return;
  }

  if (itemsCart.length === 0) {
    showToast('Tambahkan minimal 1 item', 'warn');
    return;
  }

  savingInProgress = true;
  if (btn) btn.disabled = true;
  try {
    const saved = await simpanBarangMasuk({
      supplier,
      catatan: catatan || null,
      items: itemsCart
    });
    showToast(`Barang masuk ${saved?.noNota || ''} disimpan. Stok & HPP diperbarui.`, 'success');
    initBarangMasukUI();
  } catch (err) {
    showToast('Gagal simpan: ' + err.message, 'error');
  } finally {
    savingInProgress = false;
    if (btn) btn.disabled = false;
  }
};

async function openKoreksiModal(purchaseId) {
  document.getElementById(KOREKSI_MODAL_ID)?.remove();

  const purchase = purchaseList.find(p => p.id === purchaseId);
  if (!purchase) {
    showToast('Nota barang masuk tidak ditemukan', 'error');
    return;
  }

  const allProduk = await listProduk();
  const produkMap = new Map(allProduk.map(p => [p.id, p]));
  const items = Array.isArray(purchase.items) ? purchase.items : [];

  const overlay = document.createElement('div');
  overlay.id = KOREKSI_MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'kbm-modal-title');

  overlay.innerHTML = `
    <div class="pos-modal" style="max-width:680px; width:100%;" data-modal-card>
      <div class="pos-modal-head">
        <div>
          <h2 id="kbm-modal-title" class="pos-modal-title">Koreksi Barang Masuk: ${escapeHtml(purchase.noNota)}</h2>
          <div class="pos-modal-subtitle">Supplier: ${escapeHtml(purchase.supplier)} &middot; Ubah Qty (0 untuk retur penuh) dan/atau Harga Beli. HPP &amp; stok dihitung ulang atomik.</div>
        </div>
        <button type="button" class="pos-modal-close" data-kbm-close aria-label="Tutup">&times;</button>
      </div>
      <div class="pos-modal-body" style="display:flex; flex-direction:column; gap:10px;">
        <div id="kbm-error" class="inline-error" style="display:none;"></div>

        <div style="display:flex; flex-direction:column; gap:8px;">
          ${items.map((it, idx) => {
            const p = produkMap.get(it.produkId) || { stok: 0, hpp: 0 };
            return `
              <div class="ops-modal-item" data-kbm-row="${idx}" data-produk-id="${escapeHtml(it.produkId)}">
                <div class="ops-modal-item-head">
                  <div>
                    <strong style="color:var(--text);">${escapeHtml(it.nama)}</strong>
                    <div style="font-size:12px; color:var(--text-soft);">
                      Awal: <span class="num">${it.qty}</span> &times; <span class="num">${formatRupiah(it.hargaBeli)}</span> &middot;
                      Saat ini di master: Stok <span class="num">${p.stok}</span>, HPP <span class="num">${formatRupiah(p.hpp)}</span>
                    </div>
                  </div>
                </div>
                <div class="ops-modal-item-grid">
                  <div>
                    <label style="font-size:11.5px;">Qty Baru (&ge; 0)</label>
                    <input type="text" inputmode="numeric" data-kbm-qty="${idx}" class="num" value="${Number(it.qty).toLocaleString('id-ID')}" style="width:100%; padding:7px 9px; text-align:right; font-weight:700;">
                  </div>
                  <div>
                    <label style="font-size:11.5px;">Harga Beli Baru (Rp)</label>
                    <input type="text" inputmode="numeric" data-kbm-harga="${idx}" class="num" value="${Number(it.hargaBeli).toLocaleString('id-ID')}" style="width:100%; padding:7px 9px; text-align:right; font-weight:700;">
                  </div>
                </div>
                <div class="ops-preview-diff" id="kbm-preview-${idx}">Tidak ada perubahan</div>
              </div>
            `;
          }).join('')}
        </div>

        <div>
          <label for="kbm-alasan">Alasan Koreksi / Retur Supplier</label>
          <input type="text" id="kbm-alasan" placeholder="Mis. salah ketik harga beli / retur barang rusak ke supplier" style="width:100%;">
        </div>
      </div>
      <div class="pos-modal-foot">
        <div class="pos-modal-foot-left"></div>
        <div class="pos-modal-foot-right">
          <button type="button" class="secondary" data-kbm-close>Batal <span class="shortcut-hint">Esc</span></button>
          <button type="button" class="primary" id="kbm-btn-submit">Simpan Koreksi</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  const errEl = overlay.querySelector('#kbm-error');
  const submitBtn = overlay.querySelector('#kbm-btn-submit');

  overlay.querySelectorAll('[data-kbm-qty], [data-kbm-harga]').forEach(inp => bindNumericInput(inp));

  const close = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  const updateRowPreview = (idx) => {
    const it = items[idx];
    const p = produkMap.get(it.produkId);
    const qtyEl = overlay.querySelector(`[data-kbm-qty="${idx}"]`);
    const hargaEl = overlay.querySelector(`[data-kbm-harga="${idx}"]`);
    const prevEl = overlay.querySelector(`#kbm-preview-${idx}`);
    if (!it || !p || !prevEl) return;

    const qtyBaru = readNumericInput(qtyEl);
    const hargaBeliBaru = readNumericInput(hargaEl);
    if (!Number.isSafeInteger(qtyBaru) || qtyBaru < 0 || !Number.isSafeInteger(hargaBeliBaru) || hargaBeliBaru < 0) {
      prevEl.textContent = 'Input tidak valid';
      return;
    }
    if (qtyBaru === it.qty && hargaBeliBaru === it.hargaBeli) {
      prevEl.textContent = 'Tidak ada perubahan';
      return;
    }
    try {
      const calc = hitungKoreksiPembelian({
        stokSaatIni: p.stok,
        hppSaatIni: p.hpp,
        qtyLama: it.qty,
        hargaBeliLama: it.hargaBeli,
        qtyBaru,
        hargaBeliBaru
      });
      prevEl.innerHTML =
        `Stok: <strong>${p.stok} &rarr; ${calc.stokBaru}</strong> &middot; HPP: <strong>${formatRupiah(p.hpp)} &rarr; ${formatRupiah(calc.hppBaru)}</strong>` +
        (calc.peringatanStokTerjual
          ? `<div style="margin-top:4px; color:var(--warn-text); font-weight:700;">Peringatan: sebagian barang dari nota ini sudah terjual (stok saat ini ${p.stok} &lt; qty awal ${it.qty}). Periksa kembali HPP hasil koreksi.</div>`
          : '');
    } catch (err) {
      prevEl.textContent = err.message;
    }
  };

  overlay.addEventListener('input', (e) => {
    const row = e.target.closest('[data-kbm-row]');
    if (row) updateRowPreview(Number(row.dataset.kbmRow));
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-kbm-close]')) close();
  });

  submitBtn?.addEventListener('click', async () => {
    errEl.style.display = 'none';
    const nextItems = [];
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      const qtyBaru = readNumericInput(overlay.querySelector(`[data-kbm-qty="${idx}"]`));
      const hargaBeliBaru = readNumericInput(overlay.querySelector(`[data-kbm-harga="${idx}"]`));
      if (!Number.isSafeInteger(qtyBaru) || qtyBaru < 0 || !Number.isSafeInteger(hargaBeliBaru) || hargaBeliBaru < 0) {
        errEl.textContent = `Qty/Harga pada item "${it.nama}" tidak valid.`;
        errEl.style.display = 'block';
        return;
      }
      nextItems.push({ itemIndex: idx, produkId: it.produkId, qty: qtyBaru, hargaBeli: hargaBeliBaru });
    }
    const alasan = overlay.querySelector('#kbm-alasan')?.value.trim() || 'Koreksi barang masuk';
    submitBtn.disabled = true;
    try {
      const res = await koreksiBarangMasuk({ purchaseId: purchase.id, items: nextItems, alasan });
      close();
      showToast(`Koreksi ${res.noKoreksi} tersimpan — stok & HPP diperbarui`, 'success');
      await initBarangMasukUI();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
      submitBtn.disabled = false;
    }
  });
}

window.initBarangMasukUI = initBarangMasukUI;
