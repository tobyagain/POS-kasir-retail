// UI Stok — Inventory KPIs, searchable stock table, opname, and audit trail
import { listProduk } from '../services/productService.js';
import { opnameStok, riwayatMutasi, produkMenurun, getLastOpnameMap } from '../services/stockService.js';
import { laporanNilaiAsetStok } from '../services/reportService.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { escapeHtml, formatRupiah, formatWaktu, showToast } from './utils.js';

const STOK_PAGE_SIZE = 50;
let stokAllProduk = [];
let stokCurrentPage = 1;
let stokSearchQuery = '';
let stokOnlyLow = false;
let stokSearchTimer = null;

let opnameAllProduk = [];
let opnameLastMap = new Map();
let opnameCurrentPage = 1;
let opnameSearchQuery = '';
let opnameSearchTimer = null;
let opnameDraftValues = new Map();

export async function initStokUI() {
  await renderMain();
}

function getFilteredStokList() {
  const q = stokSearchQuery.trim().toLowerCase();
  return stokAllProduk.filter((p) => {
    const matchSearch = !q || p.nama.toLowerCase().includes(q) || (p.barcode || '').toLowerCase().includes(q);
    const matchLow = !stokOnlyLow || p.stok <= p.stokMin;
    return matchSearch && matchLow;
  });
}

function renderStokTablePage() {
  const tbody = document.getElementById('stok-tbody');
  const pager = document.getElementById('stok-pagination');
  if (!tbody) return;

  const filtered = getFilteredStokList();
  const totalPages = Math.max(1, Math.ceil(filtered.length / STOK_PAGE_SIZE));
  if (stokCurrentPage > totalPages) stokCurrentPage = totalPages;
  if (stokCurrentPage < 1) stokCurrentPage = 1;
  const start = (stokCurrentPage - 1) * STOK_PAGE_SIZE;
  const pageItems = filtered.slice(start, start + STOK_PAGE_SIZE);

  if (pageItems.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-gray text-center" style="padding:2rem;">Tidak ada produk yang cocok</td></tr>';
  } else {
    tbody.innerHTML = pageItems.map((p) => `
      <tr>
        <td style="font-weight:600; color:var(--text);">${escapeHtml(p.nama)}</td>
        <td style="color:var(--text-soft);">${escapeHtml(p.satuan)}</td>
        <td class="text-right">
          <span class="badge ${p.stok <= p.stokMin ? 'badge-danger' : 'badge-success'}">
            ${p.stok} ${escapeHtml(p.satuan)}
          </span>
        </td>
        <td class="text-right" style="color:var(--text-soft);">${formatRupiah(p.hpp)}</td>
        <td class="text-right" style="color:var(--text); font-weight:600;">${formatRupiah(p.stok > 0 ? p.stok * p.hpp : 0)}</td>
        <td>
          <button class="secondary btn-sm" data-action-global="lihat-mutasi" data-value="${escapeHtml(p.id)}" data-value2="${encodeURIComponent(p.nama)}">Riwayat</button>
        </td>
      </tr>
    `).join('');
  }

  if (pager) {
    const shownFrom = filtered.length === 0 ? 0 : start + 1;
    const shownTo = Math.min(start + pageItems.length, filtered.length);
    pager.innerHTML = `
      <span>Menampilkan ${shownFrom}–${shownTo} dari ${filtered.length} produk (Halaman ${stokCurrentPage}/${totalPages})</span>
      <div class="pagination-controls">
        <button type="button" class="secondary btn-sm" data-stok-page="prev" ${stokCurrentPage <= 1 ? 'disabled' : ''}>&larr; Sebelumnya</button>
        <button type="button" class="secondary btn-sm" data-stok-page="next" ${stokCurrentPage >= totalPages ? 'disabled' : ''}>Berikutnya &rarr;</button>
      </div>
    `;
  }
}

async function renderMain() {
  const [menipis, allProduk, aset] = await Promise.all([
    produkMenurun(),
    listProduk({ aktif: true }),
    laporanNilaiAsetStok()
  ]);
  stokAllProduk = allProduk;
  const nilaiPersediaan = aset.totalNilaiAset;
  const stokAman = aset.jumlahSkuAktif - menipis.length;

  const container = document.querySelector('[data-panel="stok"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div>
          <h2 class="page-title">Kelola Stok</h2>
          <div class="page-subtitle">Pantau nilai persediaan, produk menipis, riwayat mutasi, dan opname fisik</div>
        </div>
        <button class="primary" data-action-global="show-opname">Opname Stok</button>
      </div>

      <div class="page-scroll">
        <div class="kpi-grid mb-2">
          <div class="kpi-card">
            <div class="kpi-label">Total SKU Aktif</div>
            <div class="kpi-value">${stokAllProduk.length}</div>
            <div class="kpi-sub">Produk dipantau</div>
          </div>
          <div class="kpi-card kpi-card--accent">
            <div class="kpi-label">Nilai Aset Stok</div>
            <div class="kpi-value">${formatRupiah(nilaiPersediaan)}</div>
            <div class="kpi-sub">Modal tertanam &middot; Potensi jual ${formatRupiah(aset.totalNilaiJualPotensial)}${aset.jumlahSkuMinus > 0 ? ` &middot; ${aset.jumlahSkuMinus} SKU minus` : ''}</div>
          </div>
          <div class="kpi-card kpi-card--ok">
            <div class="kpi-label">Stok Aman</div>
            <div class="kpi-value">${stokAman}</div>
            <div class="kpi-sub">Di atas stok minimum</div>
          </div>
          <div class="kpi-card ${menipis.length > 0 ? 'kpi-card--danger' : ''}">
            <div class="kpi-label">Stok Menipis / Habis</div>
            <div class="kpi-value" style="color:${menipis.length > 0 ? 'var(--danger)' : 'var(--text)'};">${menipis.length}</div>
            <div class="kpi-sub">Perlu dicek / restock</div>
          </div>
        </div>

        ${menipis.length > 0 ? `
          <details class="notice-danger mb-2">
            <summary style="font-weight:700; font-size:13.5px; cursor:pointer;">Stok Menipis (${menipis.length} produk) — klik untuk lihat daftar</summary>
            <ul style="margin:8px 0 0 0; padding-left:1.25rem; font-size:13px; max-height:220px; overflow-y:auto;">
              ${menipis.map(p => `
                <li style="margin:3px 0;">
                  <strong>${escapeHtml(p.nama)}</strong>: ${p.stok} ${escapeHtml(p.satuan)} (min: ${p.stokMin})
                </li>
              `).join('')}
            </ul>
          </details>
        ` : ''}

        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:0.85rem;">
            <h3 class="card-title" style="margin:0;">Semua Produk (${stokAllProduk.length})</h3>
            <div style="display:flex; align-items:center; gap:12px; flex:1; max-width:500px;">
              <input type="text" id="stok-cari-produk" value="${escapeHtml(stokSearchQuery)}" placeholder="Cari produk atau SKU..." style="flex:1; min-width:160px;">
              <label style="display:flex; align-items:center; gap:6px; margin:0; cursor:pointer; white-space:nowrap;">
                <input type="checkbox" id="stok-filter-menipis" ${stokOnlyLow ? 'checked' : ''}>
                <span>Hanya menipis (${menipis.length})</span>
              </label>
            </div>
          </div>

          <div class="table-wrap" style="max-height:520px;">
            <table>
              <thead>
                <tr>
                  <th>Nama Produk</th>
                  <th>Satuan</th>
                  <th class="text-right">Stok</th>
                  <th class="text-right">HPP</th>
                  <th class="text-right">Nilai Stok</th>
                  <th>Aksi</th>
                </tr>
              </thead>
              <tbody id="stok-tbody"></tbody>
            </table>
          </div>
          <div id="stok-pagination" class="pagination-bar"></div>
        </div>
      </div>
    </div>
  `;

  renderStokTablePage();

  const searchInput = document.getElementById('stok-cari-produk');
  const filterMenipis = document.getElementById('stok-filter-menipis');
  const pager = document.getElementById('stok-pagination');

  searchInput?.addEventListener('input', () => {
    clearTimeout(stokSearchTimer);
    stokSearchTimer = setTimeout(() => {
      stokSearchQuery = searchInput.value;
      stokCurrentPage = 1;
      renderStokTablePage();
    }, 120);
  });
  filterMenipis?.addEventListener('change', () => {
    stokOnlyLow = Boolean(filterMenipis.checked);
    stokCurrentPage = 1;
    renderStokTablePage();
  });
  pager?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-stok-page]');
    if (!btn) return;
    if (btn.dataset.stokPage === 'prev' && stokCurrentPage > 1) stokCurrentPage--;
    if (btn.dataset.stokPage === 'next') stokCurrentPage++;
    renderStokTablePage();
  });
}

function getFilteredOpnameList() {
  const q = opnameSearchQuery.trim().toLowerCase();
  return opnameAllProduk.filter((p) =>
    !q || p.nama.toLowerCase().includes(q) || (p.barcode || '').toLowerCase().includes(q)
  );
}

function renderOpnameTablePage() {
  const tbody = document.getElementById('opname-tbody');
  const pager = document.getElementById('opname-pagination');
  if (!tbody) return;

  const filtered = getFilteredOpnameList();
  const totalPages = Math.max(1, Math.ceil(filtered.length / STOK_PAGE_SIZE));
  if (opnameCurrentPage > totalPages) opnameCurrentPage = totalPages;
  if (opnameCurrentPage < 1) opnameCurrentPage = 1;
  const start = (opnameCurrentPage - 1) * STOK_PAGE_SIZE;
  const pageItems = filtered.slice(start, start + STOK_PAGE_SIZE);

  if (pageItems.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-gray text-center" style="padding:2rem;">Tidak ada produk yang cocok</td></tr>';
  } else {
    tbody.innerHTML = pageItems.map((p) => {
      const draft = opnameDraftValues.has(p.id) ? opnameDraftValues.get(p.id) : p.stok;
      const selisih = draft - p.stok;
      const selText = selisih === 0 ? '-' : (selisih > 0 ? `+${selisih}` : `${selisih}`);
      const selColor = selisih > 0 ? 'var(--ok)' : selisih < 0 ? 'var(--danger)' : 'var(--text-soft)';
      const lastTs = opnameLastMap.get(p.id) || null;
      return `
        <tr id="row-${escapeHtml(p.id)}" data-opname-row="${escapeHtml(p.id)}">
          <td style="font-weight:600; color:var(--text);">${escapeHtml(p.nama)}</td>
          <td class="text-right">
            <span id="stok-sistem-${escapeHtml(p.id)}" class="badge badge-info">${p.stok} ${escapeHtml(p.satuan)}</span>
          </td>
          <td style="width:120px;">
            <input type="text" inputmode="numeric" id="input-${escapeHtml(p.id)}" data-opname-input="${escapeHtml(p.id)}" data-stok-sistem="${p.stok}" class="num" value="${Number(draft).toLocaleString('id-ID')}" style="width:100%; padding:7px 9px; text-align:right; font-weight:600;">
          </td>
          <td class="text-right num" id="selisih-${escapeHtml(p.id)}" style="font-weight:700; color:${selColor};">${selText}</td>
          <td id="last-opname-${escapeHtml(p.id)}" style="font-size:12px; color:var(--text-soft);">
            ${lastTs ? formatWaktu(lastTs) : '<span class="text-gray">Belum pernah</span>'}
          </td>
          <td>
            <button id="btn-opname-${escapeHtml(p.id)}" class="primary btn-sm" data-action-global="simpan-opname" data-value="${escapeHtml(p.id)}" data-value2="${p.stok}" data-satuan="${escapeHtml(p.satuan)}">Simpan</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  tbody.querySelectorAll('input[data-opname-input]').forEach((inp) => bindNumericInput(inp));

  if (pager) {
    const shownFrom = filtered.length === 0 ? 0 : start + 1;
    const shownTo = Math.min(start + pageItems.length, filtered.length);
    pager.innerHTML = `
      <span>Menampilkan ${shownFrom}–${shownTo} dari ${filtered.length} produk (Halaman ${opnameCurrentPage}/${totalPages})</span>
      <div class="pagination-controls">
        <button type="button" class="secondary btn-sm" data-opname-page="prev" ${opnameCurrentPage <= 1 ? 'disabled' : ''}>&larr; Sebelumnya</button>
        <button type="button" class="secondary btn-sm" data-opname-page="next" ${opnameCurrentPage >= totalPages ? 'disabled' : ''}>Berikutnya &rarr;</button>
      </div>
    `;
  }
}

window.showOpnameStok = async () => {
  opnameAllProduk = await listProduk({ aktif: true });
  opnameCurrentPage = 1;
  opnameSearchQuery = '';
  opnameDraftValues = new Map();
  opnameLastMap = await getLastOpnameMap();

  const container = document.querySelector('[data-panel="stok"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header" style="justify-content:flex-start;">
        <button class="secondary" data-action-global="back-stok">← Kembali</button>
        <div>
          <h2 class="page-title">Opname Stok</h2>
          <div class="page-subtitle">Koreksi stok fisik vs sistem dengan jejak mutasi audit</div>
        </div>
      </div>

      <div class="page-scroll">
        <div class="card" style="max-width:980px;">
          <div class="notice-warn mb-2">
            <div style="font-weight:700; margin-bottom:4px;">Tentang Opname Stok</div>
            <p style="font-size:13px; margin:0; line-height:1.5;">
              Gunakan opname untuk menyesuaikan stok akibat barang rusak, hilang, atau selisih hitung fisik. Setiap simpan mencatat mutasi <code>opname</code> otomatis.
            </p>
          </div>

          <input type="text" id="opname-cari-produk" placeholder="Cari produk atau SKU untuk opname..." class="mb-2" style="width:100%;">

          <div class="table-wrap" style="max-height:520px;">
            <table>
              <thead>
                <tr>
                  <th>Produk</th>
                  <th class="text-right">Stok Sistem</th>
                  <th>Stok Fisik (Baru)</th>
                  <th class="text-right">Selisih</th>
                  <th>Terakhir Opname</th>
                  <th>Aksi</th>
                </tr>
              </thead>
              <tbody id="opname-tbody"></tbody>
            </table>
          </div>
          <div id="opname-pagination" class="pagination-bar"></div>
        </div>
      </div>
    </div>
  `;

  renderOpnameTablePage();

  const opnameSearch = document.getElementById('opname-cari-produk');
  const opnameTbody = document.getElementById('opname-tbody');
  const opnamePager = document.getElementById('opname-pagination');

  opnameSearch?.addEventListener('input', () => {
    clearTimeout(opnameSearchTimer);
    opnameSearchTimer = setTimeout(() => {
      opnameSearchQuery = opnameSearch.value;
      opnameCurrentPage = 1;
      renderOpnameTablePage();
    }, 120);
  });

  // Event delegation tunggal untuk input selisih opname
  opnameTbody?.addEventListener('input', (e) => {
    const input = e.target.closest('input[data-opname-input]');
    if (!input) return;
    const produkId = input.dataset.opnameInput;
    const btn = document.getElementById(`btn-opname-${produkId}`);
    const stokSistemNow = Number(btn?.dataset.value2 ?? input.dataset.stokSistem ?? 0);
    const stokBaru = readNumericInput(input);
    const safeBaru = Number.isSafeInteger(stokBaru) ? stokBaru : 0;
    opnameDraftValues.set(produkId, safeBaru);
    const selisihLabel = document.getElementById(`selisih-${produkId}`);
    if (selisihLabel) {
      const selisih = safeBaru - stokSistemNow;
      selisihLabel.textContent = selisih > 0 ? `+${selisih}` : `${selisih}`;
      selisihLabel.style.color = selisih > 0 ? 'var(--ok)' : selisih < 0 ? 'var(--danger)' : 'var(--text-soft)';
    }
  });

  opnamePager?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-opname-page]');
    if (!btn) return;
    if (btn.dataset.opnamePage === 'prev' && opnameCurrentPage > 1) opnameCurrentPage--;
    if (btn.dataset.opnamePage === 'next') opnameCurrentPage++;
    renderOpnameTablePage();
  });
};

window.simpanOpname = async (produkId, stokLama) => {
  const input = document.getElementById(`input-${produkId}`);
  const btn = document.getElementById(`btn-opname-${produkId}`);
  const stokSistemAktif = Number(btn?.dataset.value2 ?? stokLama);
  const stokBaru = readNumericInput(input);

  if (!Number.isSafeInteger(stokBaru) || stokBaru < 0) {
    showToast('Isi stok fisik yang valid', 'warn');
    return;
  }

  if (stokBaru === stokSistemAktif) {
    showToast('Stok tidak berubah', 'info');
    return;
  }

  const selisih = stokBaru - stokSistemAktif;
  const konfirm = confirm(`Opname stok?\n\nStok sistem: ${stokSistemAktif}\nStok baru: ${stokBaru}\nSelisih: ${selisih >= 0 ? '+' : ''}${selisih}\n\nLanjutkan?`);
  if (!konfirm) return;

  try {
    await opnameStok(produkId, stokBaru);
    const nowTs = Date.now();
    opnameLastMap.set(produkId, nowTs);
    opnameDraftValues.delete(produkId);
    const item = opnameAllProduk.find(p => p.id === produkId);
    if (item) item.stok = stokBaru;
    if (btn) btn.dataset.value2 = String(stokBaru);
    if (input) input.dataset.stokSistem = String(stokBaru);
    const satuan = btn?.dataset.satuan || '';
    const sistemEl = document.getElementById(`stok-sistem-${produkId}`);
    if (sistemEl) sistemEl.textContent = `${stokBaru} ${satuan}`.trim();
    const selisihEl = document.getElementById(`selisih-${produkId}`);
    if (selisihEl) {
      selisihEl.textContent = 'Tersimpan';
      selisihEl.style.color = 'var(--ok)';
    }
    const lastEl = document.getElementById(`last-opname-${produkId}`);
    if (lastEl) lastEl.textContent = formatWaktu(nowTs);
    showToast('Opname stok tersimpan', 'success');
  } catch (err) {
    showToast('Gagal opname: ' + err.message, 'error');
  }
};

window.lihatMutasi = async (produkId, namaProduk) => {
  const mutasi = await riwayatMutasi(produkId);

  const badgeClass = (tipe) => {
    if (tipe === 'masuk' || tipe === 'void' || tipe === 'retur') return 'badge-success';
    if (tipe === 'jual') return 'badge-danger';
    return 'badge-warning';
  };

  const container = document.querySelector('[data-panel="stok"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header" style="justify-content:flex-start;">
        <button class="secondary" data-action-global="back-stok">← Kembali</button>
        <div>
          <h2 class="page-title">Riwayat Mutasi: ${escapeHtml(namaProduk)}</h2>
          <div class="page-subtitle">Menampilkan ${mutasi.length} mutasi terbaru</div>
        </div>
      </div>

      <div class="page-scroll">
        ${mutasi.length === 0 ? `
          <div class="card text-center" style="padding:3rem; color:var(--text-soft);">
            <h3 style="color:var(--text-mute); margin-bottom:0.5rem;">Belum Ada Mutasi</h3>
            <p>Mutasi muncul setelah ada barang masuk, penjualan, atau opname.</p>
          </div>
        ` : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Tanggal</th>
                  <th>Tipe</th>
                  <th>Keterangan</th>
                  <th class="text-right">Qty</th>
                  <th class="text-right">Saldo</th>
                </tr>
              </thead>
              <tbody>
                ${mutasi.map(m => {
                  const qty = Number(m.qty || 0);
                  const qtyStr = qty > 0 ? `+${qty}` : String(qty);
                  const ket = m.catatan || m.refNo || '-';
                  return `
                    <tr>
                      <td style="color:var(--text-soft);">${formatWaktu(m.tanggal)}</td>
                      <td><span class="badge ${badgeClass(m.tipe)}">${escapeHtml(m.tipe || '-')}</span></td>
                      <td style="color:var(--text-soft);">${escapeHtml(ket)}</td>
                      <td class="text-right font-bold" style="color:${qty >= 0 ? 'var(--ok)' : 'var(--danger)'};">${qtyStr}</td>
                      <td class="text-right font-bold" style="color:var(--accent-text);">${m.saldoSesudah ?? '-'}</td>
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
};

window.initStokUI = initStokUI;
