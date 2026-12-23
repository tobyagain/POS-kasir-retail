// UI Produk — High-contrast table, multi-filter, live margin preview, dropzone CSV
import { listProduk, buatProduk, updateProduk, nonaktifkanProduk } from '../services/productService.js';
import { simpanBarangMasuk } from '../services/purchaseService.js';
import { suggestNextNumericSku } from '../core/importProduk.js';
import { normalizeWholesaleTiers, formatWholesaleSummary } from '../core/wholesale.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { escapeHtml, formatRupiah, showToast } from './utils.js';

let produkList = [];
let selectedRowIndex = -1;

function bindProdukPanelDelegation() {
  const panel = document.querySelector('[data-panel="produk"]');
  if (!panel || panel.dataset.produkBound === '1') return;
  panel.dataset.produkBound = '1';

  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action-produk]');
    if (!btn) return;
    const action = btn.dataset.actionProduk;
    if (action === 'download-template') window.downloadTemplateProduk();
    if (action === 'show-import') window.showImportProduk();
    if (action === 'show-tambah') window.showFormTambahProduk();
    if (action === 'back-list') initProdukUI();
    if (action === 'jalankan-import') window.jalankanImportProduk();
    if (action === 'auto-sku') {
      const input = document.querySelector('#form-produk input[name="barcode"]');
      if (input) {
        const nextSku = suggestNextNumericSku(produkList);
        input.value = nextSku;
        input.focus();
        showToast(`SKU otomatis: ${nextSku}`, 'info');
      }
    }
    if (action === 'tambah-tier') {
      const wrap = btn.closest('.grosir-section')?.querySelector('.grosir-tiers-list');
      if (wrap) appendWholesaleTierRow(wrap);
    }
    if (action === 'hapus-tier') {
      btn.closest('.grosir-tier-row')?.remove();
    }
  });
}

function buildWholesaleRowHtml(tier = {}) {
  const minQtyVal = tier.minQty ? String(tier.minQty) : '';
  const hargaVal = tier.harga !== undefined && tier.harga !== null && tier.harga !== ''
    ? Number(tier.harga).toLocaleString('id-ID')
    : '';
  return `
    <div class="grosir-tier-row" style="display:grid; grid-template-columns:110px 1fr auto; gap:8px; align-items:center; margin-bottom:8px;">
      <input type="text" inputmode="numeric" data-grosir-min-qty class="num" placeholder="Min Qty (>=2)" value="${escapeHtml(minQtyVal)}" style="width:100%; text-align:right;">
      <input type="text" inputmode="numeric" data-grosir-harga class="num" placeholder="Harga Satuan Rp" value="${escapeHtml(hargaVal)}" style="width:100%; text-align:right;">
      <button type="button" class="secondary btn-danger btn-sm" data-action-produk="hapus-tier">Hapus</button>
    </div>
  `;
}

function buildWholesaleSectionHtml(tiers = []) {
  const normalized = normalizeWholesaleTiers(tiers);
  return `
    <div class="grosir-section mt-2" style="padding:12px; background:var(--surface-2); border:1px solid var(--border); border-radius:8px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
        <div>
          <div style="font-size:13px; font-weight:700; color:var(--text);">Harga Grosir Bertingkat (Opsional)</div>
          <div style="font-size:11.5px; color:var(--text-mute);">Otomatis aktif di Kasir saat qty mencapai minimal jumlah beli (&gt;= 2).</div>
        </div>
        <button type="button" class="secondary btn-sm" data-action-produk="tambah-tier">+ Tambah Tingkat Grosir</button>
      </div>
      <div class="grosir-tiers-list">
        ${normalized.map(t => buildWholesaleRowHtml(t)).join('')}
      </div>
    </div>
  `;
}

function bindWholesaleNumericInputs(root) {
  if (!root) return;
  root.querySelectorAll('[data-grosir-min-qty], [data-grosir-harga]').forEach((inp) => {
    if (inp.dataset.grosirNumBound === '1') return;
    inp.dataset.grosirNumBound = '1';
    bindNumericInput(inp);
  });
}

function appendWholesaleTierRow(listEl, tier = {}) {
  const temp = document.createElement('div');
  temp.innerHTML = buildWholesaleRowHtml(tier);
  const row = temp.firstElementChild;
  if (!row) return;
  listEl.appendChild(row);
  bindWholesaleNumericInputs(row);
  row.querySelector('[data-grosir-min-qty]')?.focus();
}

function readWholesaleTiersFromForm(form) {
  const rows = form.querySelectorAll('.grosir-tier-row');
  const raw = [];
  rows.forEach((row) => {
    const minEl = row.querySelector('[data-grosir-min-qty]');
    const hargaEl = row.querySelector('[data-grosir-harga]');
    const minVal = minEl ? readNumericInput(minEl) : 0;
    const hargaVal = hargaEl ? readNumericInput(hargaEl) : 0;
    if (minEl?.value.trim() !== '' && hargaEl?.value.trim() !== '') {
      raw.push({ minQty: minVal, harga: hargaVal });
    }
  });
  return normalizeWholesaleTiers(raw);
}

function buildKategoriDatalistHtml() {
  const cats = [...new Set(produkList.map(p => (p.kategori || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  return `<datalist id="produk-kategori-list">${cats.map(c => `<option value="${escapeHtml(c)}">`).join('')}</datalist>`;
}

export async function initProdukUI() {
  bindProdukPanelDelegation();
  await renderList();
}

function calcMarginPct(hargaJual, hpp) {
  if (!hargaJual || hargaJual <= 0) return '-';
  const pct = Math.round(((hargaJual - hpp) / hargaJual) * 1000) / 10;
  return `${pct.toLocaleString('id-ID')}%`;
}

async function renderList() {
  produkList = await listProduk({ aktif: true });
  const categories = [...new Set(produkList.map(p => (p.kategori || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  const container = document.querySelector('[data-panel="produk"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div>
          <h2 class="page-title">Daftar Produk (<span id="produk-count">${produkList.length}</span>)</h2>
          <div class="page-subtitle">Kelola master barang, harga jual, dan import saldo awal CSV</div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="secondary" data-action-produk="download-template">Template CSV</button>
          <button class="secondary" data-action-produk="show-import">Import CSV</button>
          <button class="primary" data-action-produk="show-tambah">+ Tambah Produk</button>
        </div>
      </div>

      <div class="toolbar" style="flex-shrink:0;">
        <input type="text" id="input-cari-produk" placeholder="Cari nama produk atau SKU / barcode…" style="flex:1; min-width:220px;">
        <select id="produk-filter-kategori" style="min-width:160px;">
          <option value="">Semua Kategori</option>
          ${categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
        </select>
        <select id="produk-filter-stok" style="min-width:155px;">
          <option value="all">Semua Status Stok</option>
          <option value="low">Stok Menipis</option>
          <option value="zero">Stok Kosong (<= 0)</option>
        </select>
      </div>

      <div class="page-scroll" id="produk-list-wrap">
        ${produkList.length === 0 ? `
          <div class="card text-center" style="padding:3rem; color:var(--text-soft);">
            <h3 style="color:var(--text-mute); margin-bottom:0.5rem;">Belum Ada Produk</h3>
            <p>Klik "Tambah Produk" atau "Import CSV" untuk mulai menambahkan barang jualan.</p>
          </div>
        ` : `
          <div class="table-wrap" style="max-height:100%;">
            <table>
              <thead>
                <tr>
                  <th>SKU / Barcode</th>
                  <th>Nama Produk</th>
                  <th>Kategori</th>
                  <th>Satuan</th>
                  <th class="text-right">Harga Jual</th>
                  <th class="text-right">HPP</th>
                  <th class="text-right">Margin</th>
                  <th class="text-right">Stok</th>
                  <th>Aksi</th>
                </tr>
              </thead>
              <tbody id="produk-tbody">
                ${produkList.map((p, i) => `
                  <tr data-produk-row="${i}" data-produk-id="${escapeHtml(p.id)}" style="cursor:pointer;">
                    <td>${p.barcode ? `<span class="mono-code">${escapeHtml(p.barcode)}</span>` : '<span class="text-gray">-</span>'}</td>
                    <td style="font-weight:600; color:var(--text);">${escapeHtml(p.nama)}</td>
                    <td style="color:var(--text-soft);">${escapeHtml(p.kategori || '-')}</td>
                    <td style="color:var(--text-soft);">${escapeHtml(p.satuan)}</td>
                    <td class="text-right font-bold" style="color:var(--accent-text);">
                      ${formatRupiah(p.hargaJual)}
                      ${Array.isArray(p.hargaGrosir) && p.hargaGrosir.length > 0
                        ? `<span class="badge badge-info" style="margin-left:4px; font-size:10.5px; padding:2px 6px;" title="${escapeHtml(formatWholesaleSummary(p.hargaGrosir))}">Grosir</span>`
                        : ''}
                    </td>
                    <td class="text-right" style="color:var(--text-soft);">${formatRupiah(p.hpp)}</td>
                    <td class="text-right" style="color:var(--text-soft);">${p.hpp > 0 ? calcMarginPct(p.hargaJual, p.hpp) : '-'}</td>
                    <td class="text-right">
                      <span class="${p.stok <= p.stokMin ? 'badge badge-danger' : 'badge badge-success'}">
                        ${p.stok} ${escapeHtml(p.satuan)}
                      </span>
                    </td>
                    <td>
                      <div style="display:flex; gap:6px;">
                        <button class="secondary btn-sm" data-action-global="edit-produk" data-value="${escapeHtml(p.id)}">Edit</button>
                        <button class="secondary btn-danger btn-sm" data-action-global="hapus-produk" data-value="${escapeHtml(p.id)}">Hapus</button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    </div>
  `;

  bindProdukListEvents();
}

function bindProdukListEvents() {
  const input = document.getElementById('input-cari-produk');
  const catSelect = document.getElementById('produk-filter-kategori');
  const stokSelect = document.getElementById('produk-filter-stok');
  if (!input) return;

  selectedRowIndex = -1;

  const applyFilter = () => {
    selectedRowIndex = -1;
    filterProdukRows(
      input.value.trim().toLowerCase(),
      catSelect?.value || '',
      stokSelect?.value || 'all'
    );
  };

  input.addEventListener('input', applyFilter);
  catSelect?.addEventListener('change', applyFilter);
  stokSelect?.addEventListener('change', applyFilter);

  input.addEventListener('keydown', (e) => {
    const rows = visibleProdukRows();
    if (e.key === 'ArrowDown') { e.preventDefault(); moveRowSelection(rows, 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveRowSelection(rows, -1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const target = selectedRowIndex >= 0 && rows[selectedRowIndex] ? rows[selectedRowIndex] : rows[0];
      if (target) window.editProduk(target.dataset.produkId);
    }
    else if (e.key === 'Escape') {
      e.preventDefault();
      input.value = '';
      applyFilter();
    }
  });

  document.getElementById('produk-tbody')?.addEventListener('click', (e) => {
    const tr = e.target.closest('[data-produk-row]');
    if (!tr || e.target.closest('button')) return;
    window.editProduk(tr.dataset.produkId);
  });
}

function visibleProdukRows() {
  return Array.from(document.querySelectorAll('#produk-tbody [data-produk-row]'))
    .filter(r => r.style.display !== 'none');
}

function moveRowSelection(rows, delta) {
  if (rows.length === 0) return;
  selectedRowIndex = (selectedRowIndex + delta + rows.length) % rows.length;
  rows.forEach((r) => { r.style.background = ''; });
  const row = rows[selectedRowIndex];
  row.style.background = 'var(--accent-soft)';
  row.scrollIntoView({ block: 'nearest' });
}

function filterProdukRows(q, kategori, stokFilter) {
  document.querySelectorAll('#produk-tbody [data-produk-row]').forEach((r) => {
    const p = produkList.find(x => x.id === r.dataset.produkId);
    if (!p) return;
    const matchText = !q || p.nama.toLowerCase().includes(q) || (p.barcode || '').toLowerCase().includes(q);
    const matchCat = !kategori || (p.kategori || '').trim() === kategori;
    const matchStok =
      stokFilter === 'all' ||
      (stokFilter === 'low' && p.stok <= p.stokMin) ||
      (stokFilter === 'zero' && p.stok <= 0);
    r.style.display = matchText && matchCat && matchStok ? '' : 'none';
  });
  const count = visibleProdukRows().length;
  const label = document.getElementById('produk-count');
  if (label) label.textContent = count;
}

// ===== Import produk dari CSV =====

window.downloadTemplateProduk = async () => {
  if (!window.__importProdukCore) {
    window.__importProdukCore = await import('../core/importProduk.js');
  }
  const { TEMPLATE_CSV } = window.__importProdukCore;
  const blob = new Blob(['\ufeff' + TEMPLATE_CSV], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'template-import-produk.csv';
  a.click();
  URL.revokeObjectURL(a.href);
};

window.showImportProduk = async () => {
  if (!window.__importProdukCore) {
    window.__importProdukCore = await import('../core/importProduk.js');
  }
  const container = document.querySelector('[data-panel="produk"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header" style="justify-content:flex-start;">
        <button class="secondary" data-action-produk="back-list">← Kembali</button>
        <div>
          <h2 class="page-title">Import Produk dari CSV</h2>
          <div class="page-subtitle">Dukung master produk atau migrasi saldo awal (kolom opsional hpp &amp; stok)</div>
        </div>
      </div>

      <div class="page-scroll">
        <div class="card" style="max-width:780px;">
          <div class="notice-info mb-2">
            <div style="font-size:13px; font-weight:700; margin-bottom:4px;">Panduan Import</div>
            <ol style="font-size:13px; margin:0; padding-left:1.2rem; line-height:1.6;">
              <li>Download <strong>Template CSV</strong>, buka di Excel</li>
              <li>Isi kolom standar (<code>barcode</code>, <code>nama</code>, <code>kategori</code>, <code>satuan</code>, <code>hargaJual</code>, <code>stokMin</code>)</li>
              <li>Save As → <strong>CSV (delimited)</strong>, lalu pilih file di bawah</li>
            </ol>
            <div style="font-size:12px; margin-top:8px;">
              Kolom opsional <code>hpp</code> &amp; <code>stok</code> didukung untuk import saldo awal (stok &gt; 0 otomatis dicatat lewat mutasi Barang Masuk). Produk yang sudah ada dengan barcode kosong otomatis dilengkapi SKU-nya saat import ulang tanpa menggandakan stok.
            </div>
          </div>

          <div class="file-dropzone mb-2">
            <label for="file-import-produk" style="margin-bottom:8px; cursor:pointer;">Pilih file CSV dari komputer Anda</label>
            <input type="file" id="file-import-produk" accept=".csv,text/csv">
          </div>
          <div id="import-preview"></div>
        </div>
      </div>
    </div>
  `;

  document.getElementById('file-import-produk').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const { produkList: parsed, errors, skipped, hasSaldoAwal } = window.__importProdukCore.parseImportProduk(text);
    renderImportPreview(parsed, errors, skipped, hasSaldoAwal);
  });
};

function renderImportPreview(list, errors, skipped, hasSaldoAwal = false) {
  const el = document.getElementById('import-preview');

  if (list.length === 0 && errors.length > 0) {
    el.innerHTML = `
      <div class="notice-danger" style="font-size:13px;">
        ${errors.map(err => `<div>${escapeHtml(err)}</div>`).join('')}
      </div>`;
    return;
  }

  el.innerHTML = `
    <div class="mb-2" style="font-size:14px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
      <strong style="color:var(--ok);">${list.length} produk siap diimport</strong>
      ${hasSaldoAwal ? '<span class="badge badge-info">Dengan Saldo Awal HPP/Stok</span>' : ''}
      ${skipped > 0 ? `<span class="badge badge-danger">${skipped} baris di-skip</span>` : ''}
    </div>
    ${errors.length > 0 ? `
      <div class="notice-danger mb-2" style="font-size:12px; max-height:120px; overflow-y:auto;">
        ${errors.map(err => `<div>${escapeHtml(err)}</div>`).join('')}
      </div>` : ''}
    <div class="table-wrap mb-2" style="max-height:300px;">
      <table style="font-size:13px;">
        <thead><tr><th>SKU / Barcode</th><th>Nama</th><th>Kategori</th><th>Satuan</th><th class="text-right">Harga Jual</th>${hasSaldoAwal ? '<th class="text-right">HPP</th><th class="text-right">Stok</th>' : ''}<th class="text-right">Stok Min</th></tr></thead>
        <tbody>
          ${list.map(p => `
            <tr>
              <td>${p.barcode ? `<span class="mono-code">${escapeHtml(p.barcode)}</span>` : '-'}</td>
              <td style="font-weight:600;">${escapeHtml(p.nama)}</td>
              <td>${escapeHtml(p.kategori || '-')}</td>
              <td>${escapeHtml(p.satuan)}</td>
              <td class="text-right">${formatRupiah(p.hargaJual)}</td>
              ${hasSaldoAwal ? `<td class="text-right">${formatRupiah(p.hpp || 0)}</td><td class="text-right">${p.stok ?? 0}</td>` : ''}
              <td class="text-right">${p.stokMin}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <button class="primary" id="btn-jalankan-import" style="width:100%; padding:13px; font-size:15px;" data-action-produk="jalankan-import">
      Import ${list.length} Produk
    </button>
  `;

  window.__importProdukData = list;
}

window.jalankanImportProduk = async () => {
  const list = window.__importProdukData || [];
  if (list.length === 0) return;

  const btn = document.getElementById('btn-jalankan-import');
  if (btn) { btn.disabled = true; btn.textContent = 'Mengimport…'; }

  const existing = await listProduk();
  const barcodeAda = new Set(existing.filter(p => p.barcode).map(p => p.barcode));
  const byNama = new Map(existing.map(p => [p.nama.trim().toLowerCase(), p]));

  let imported = 0, skuUpdated = 0, dupSkipped = 0, failed = 0;
  const saldoAwalItems = [];

  for (const p of list) {
    const namaKey = p.nama.trim().toLowerCase();
    const existingByNama = byNama.get(namaKey);
    if (existingByNama) {
      if (!existingByNama.barcode && p.barcode && !barcodeAda.has(p.barcode)) {
        try {
          await updateProduk(existingByNama.id, { barcode: p.barcode });
          existingByNama.barcode = p.barcode;
          barcodeAda.add(p.barcode);
          skuUpdated++;
        } catch (err) {
          failed++;
          console.error('Update SKU gagal:', p.nama, err);
        }
      } else {
        dupSkipped++;
      }
      continue;
    }

    if (p.barcode && barcodeAda.has(p.barcode)) {
      dupSkipped++;
      continue;
    }

    try {
      const stokAwal = Number(p.stok || 0);
      const hppAwal = Number(p.hpp || 0);
      const created = await buatProduk({
        barcode: p.barcode,
        nama: p.nama,
        kategori: p.kategori,
        satuan: p.satuan,
        hargaJual: p.hargaJual,
        stokMin: p.stokMin,
        hpp: stokAwal > 0 ? 0 : hppAwal
      });
      imported++;
      if (p.barcode) barcodeAda.add(p.barcode);
      byNama.set(namaKey, created);

      if (stokAwal > 0) {
        saldoAwalItems.push({
          produkId: created.id,
          nama: created.nama,
          qty: stokAwal,
          hargaBeli: hppAwal
        });
      }
    } catch (err) {
      failed++;
      console.error('Import gagal:', p.nama, err);
    }
  }

  let saldoAwalCount = 0;
  let saldoAwalErr = '';
  if (saldoAwalItems.length > 0) {
    try {
      await simpanBarangMasuk({
        supplier: 'Saldo Awal (Import CSV)',
        items: saldoAwalItems,
        catatan: 'Import saldo awal produk'
      });
      saldoAwalCount = saldoAwalItems.length;
    } catch (err) {
      saldoAwalErr = err.message;
      console.error('Saldo awal gagal dicatat:', err);
    }
  }

  const el = document.getElementById('import-preview');
  el.innerHTML = `
    <div class="notice-success text-center" style="padding:1.5rem;">
      <div style="font-size:18px; font-weight:700; margin-bottom:8px;">Import selesai</div>
      <div style="font-size:14px;">
        ${imported} produk ditambahkan
        ${skuUpdated > 0 ? ` · ${skuUpdated} barcode/SKU dilengkapi` : ''}
        ${saldoAwalCount > 0 ? ` · ${saldoAwalCount} produk diisi stok awal via Barang Masuk` : ''}
        ${dupSkipped > 0 ? ` · ${dupSkipped} duplikat di-skip` : ''}
        ${failed > 0 ? ` · <span class="text-red">${failed} gagal</span>` : ''}
      </div>
      ${saldoAwalErr ? `<div class="text-red mt-1" style="font-size:12px;">Catatan saldo awal gagal: ${escapeHtml(saldoAwalErr)}</div>` : ''}
      <button class="primary mt-2" data-action-produk="back-list">Lihat Daftar Produk</button>
    </div>
  `;
};

window.showFormTambahProduk = () => {
  const container = document.querySelector('[data-panel="produk"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header" style="justify-content:flex-start;">
        <button class="secondary" data-action-produk="back-list">← Kembali</button>
        <h2 class="page-title">Tambah Produk Baru</h2>
      </div>

      <div class="page-scroll">
        <div class="card" style="max-width:600px;">
          <form id="form-produk">
            ${buildKategoriDatalistHtml()}
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:1rem;">
              <div>
                <label>SKU / Barcode (opsional)</label>
                <div style="display:flex; gap:6px;">
                  <input type="text" name="barcode" placeholder="Scan atau ketik kode" style="flex:1; min-width:0;">
                  <button type="button" class="secondary btn-sm" data-action-produk="auto-sku" title="Isi nomor SKU berikutnya">Auto SKU</button>
                </div>
              </div>
              <div>
                <label>Kategori</label>
                <input type="text" name="kategori" list="produk-kategori-list" placeholder="Pilih atau ketik kategori" style="width:100%;">
              </div>
            </div>

            <div class="mt-1">
              <label>Nama Produk <span class="text-red">*</span></label>
              <input type="text" name="nama" required placeholder="Misal: Apollo Biru BSR" style="width:100%;">
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:1rem; margin-top:1rem;">
              <div>
                <label>Satuan <span class="text-red">*</span></label>
                <select name="satuan" required style="width:100%;">
                  <option value="pcs">pcs</option>
                  <option value="box">box</option>
                  <option value="dus">dus</option>
                  <option value="kg">kg</option>
                  <option value="liter">liter</option>
                </select>
              </div>
              <div>
                <label>Stok Minimum</label>
                <input type="text" inputmode="numeric" name="stokMin" value="5" class="num" placeholder="Alert stok menipis" style="width:100%; text-align:right;">
              </div>
            </div>

            <div class="mt-1">
              <label>Harga Jual (Rp) <span class="text-red">*</span></label>
              <input type="text" inputmode="numeric" name="hargaJual" id="input-harga-jual" class="num" required placeholder="Harga jual ke pelanggan" style="width:100%; font-size:16px; font-weight:700; text-align:right;">
            </div>

            ${buildWholesaleSectionHtml([])}

            <div class="notice-info mt-2">
              <div style="font-size:12px; font-weight:700; margin-bottom:4px;">Catatan HPP &amp; Stok</div>
              <p style="font-size:12px; margin:0; line-height:1.5;">
                HPP dan Stok otomatis terisi saat mencatat pembelian di tab <strong>Barang Masuk</strong>.
              </p>
            </div>

            <div class="flex gap-1 mt-2">
              <button type="submit" class="primary" style="flex:1;">Simpan Produk</button>
              <button type="button" class="secondary" data-action-produk="back-list">Batal</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  `;

  bindNumericInput(document.getElementById('input-harga-jual'));
  bindNumericInput(document.querySelector('#form-produk [name="stokMin"]'));
  bindWholesaleNumericInputs(document.getElementById('form-produk'));

  document.getElementById('form-produk').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    try {
      await buatProduk({
        barcode: form.barcode.value.trim(),
        nama: form.nama.value.trim(),
        kategori: form.kategori.value.trim(),
        satuan: form.satuan.value,
        hargaJual: readNumericInput(form.hargaJual),
        stokMin: readNumericInput(form.stokMin),
        hargaGrosir: readWholesaleTiersFromForm(form)
      });
      showToast('Produk berhasil ditambahkan', 'success');
      initProdukUI();
    } catch (err) {
      showToast('Gagal: ' + err.message, 'error');
    }
  };
};

window.editProduk = async (produkId) => {
  const produk = produkList.find(p => p.id === produkId);
  if (!produk) return;

  const container = document.querySelector('[data-panel="produk"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header" style="justify-content:flex-start;">
        <button class="secondary" data-action-produk="back-list">← Kembali</button>
        <h2 class="page-title">Edit Produk: ${escapeHtml(produk.nama)}</h2>
      </div>

      <div class="page-scroll">
        <div class="card" style="max-width:600px;">
          <form id="form-edit">
            ${buildKategoriDatalistHtml()}
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:1rem;">
              <div>
                <label>SKU / Barcode</label>
                <input type="text" name="barcode" value="${escapeHtml(produk.barcode || '')}" style="width:100%;">
              </div>
              <div>
                <label>Kategori</label>
                <input type="text" name="kategori" list="produk-kategori-list" value="${escapeHtml(produk.kategori || '')}" style="width:100%;">
              </div>
            </div>

            <div class="mt-1">
              <label>Nama Produk <span class="text-red">*</span></label>
              <input type="text" name="nama" value="${escapeHtml(produk.nama)}" required style="width:100%;">
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:1rem; margin-top:1rem;">
              <div>
                <label>Satuan</label>
                <select name="satuan" required style="width:100%;">
                  <option value="pcs" ${produk.satuan === 'pcs' ? 'selected' : ''}>pcs</option>
                  <option value="box" ${produk.satuan === 'box' ? 'selected' : ''}>box</option>
                  <option value="dus" ${produk.satuan === 'dus' ? 'selected' : ''}>dus</option>
                  <option value="kg" ${produk.satuan === 'kg' ? 'selected' : ''}>kg</option>
                  <option value="liter" ${produk.satuan === 'liter' ? 'selected' : ''}>liter</option>
                </select>
              </div>
              <div>
                <label>Stok Minimum</label>
                <input type="text" inputmode="numeric" name="stokMin" class="num" value="${produk.stokMin.toLocaleString('id-ID')}" style="width:100%; text-align:right;">
              </div>
            </div>

            <div class="mt-1">
              <label>Harga Jual (Rp) <span class="text-red">*</span></label>
              <input type="text" inputmode="numeric" name="hargaJual" id="edit-harga-jual" class="num" value="${produk.hargaJual.toLocaleString('id-ID')}" required style="width:100%; font-size:16px; font-weight:700; text-align:right;">
            </div>

            ${buildWholesaleSectionHtml(produk.hargaGrosir || [])}

            <div style="margin-top:1rem; padding:1rem; background:var(--surface-2); border:1px solid var(--border); border-radius:8px;">
              <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:1rem; font-size:13px;">
                <div>
                  <span style="color:var(--text-soft);">HPP Saat Ini</span>
                  <div class="num" style="font-weight:700; color:var(--accent-text);">${formatRupiah(produk.hpp)}</div>
                </div>
                <div>
                  <span style="color:var(--text-soft);">Estimasi Margin</span>
                  <div id="edit-margin-preview" class="num" style="font-weight:700; color:var(--ok);">
                    ${formatRupiah(produk.hargaJual - produk.hpp)} (${calcMarginPct(produk.hargaJual, produk.hpp)})
                  </div>
                </div>
                <div>
                  <span style="color:var(--text-soft);">Stok Saat Ini</span>
                  <div class="num" style="font-weight:700; color:${produk.stok <= produk.stokMin ? 'var(--danger)' : 'var(--ok)'};">${produk.stok} ${escapeHtml(produk.satuan)}</div>
                </div>
              </div>
              <p style="font-size:11.5px; color:var(--text-mute); margin:8px 0 0 0;">
                HPP &amp; Stok tidak bisa diedit manual. Update via tab Barang Masuk atau Stok.
              </p>
            </div>

            <div class="flex gap-1 mt-2">
              <button type="submit" class="primary" style="flex:1;">Update Produk</button>
              <button type="button" class="secondary" data-action-produk="back-list">Batal</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  `;

  const stokMinInput = document.querySelector('#form-edit [name="stokMin"]');
  const hargaInput = document.getElementById('edit-harga-jual');
  bindNumericInput(stokMinInput);
  bindNumericInput(hargaInput);
  bindWholesaleNumericInputs(document.getElementById('form-edit'));

  hargaInput?.addEventListener('input', () => {
    const h = readNumericInput(hargaInput) || 0;
    const prev = document.getElementById('edit-margin-preview');
    if (prev) {
      const diff = h - produk.hpp;
      prev.textContent = `${formatRupiah(diff)} (${calcMarginPct(h, produk.hpp)})`;
      prev.style.color = diff >= 0 ? 'var(--ok)' : 'var(--danger)';
    }
  });

  document.getElementById('form-edit').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    try {
      await updateProduk(produkId, {
        barcode: form.barcode.value.trim(),
        nama: form.nama.value.trim(),
        kategori: form.kategori.value.trim(),
        satuan: form.satuan.value,
        hargaJual: readNumericInput(form.hargaJual),
        stokMin: readNumericInput(form.stokMin),
        hargaGrosir: readWholesaleTiersFromForm(form)
      });
      showToast('Produk berhasil diupdate', 'success');
      initProdukUI();
    } catch (err) {
      showToast('Gagal: ' + err.message, 'error');
    }
  };
};

window.hapusProduk = async (produkId) => {
  const produk = produkList.find(p => p.id === produkId);
  if (!produk) return;

  const konfirm = confirm(`Nonaktifkan produk "${produk.nama}"?\n\nProduk akan disembunyikan dari Kasir (riwayat transaksi lama tetap aman).`);
  if (!konfirm) return;

  try {
    await nonaktifkanProduk(produkId);
    showToast('Produk dinonaktifkan', 'warn');
    initProdukUI();
  } catch (err) {
    showToast('Gagal: ' + err.message, 'error');
  }
};

window.initProdukUI = initProdukUI;
