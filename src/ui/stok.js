// UI Stok — Inventory KPIs, searchable stock table, opname, and audit trail
import { listProduk } from '../services/productService.js';
import { opnameStok, riwayatMutasi, produkMenurun } from '../services/stockService.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { escapeHtml, formatRupiah, formatWaktu, showToast } from './utils.js';

export async function initStokUI() {
  await renderMain();
}

async function renderMain() {
  const menipis = await produkMenurun();
  const produkList = await listProduk({ aktif: true });
  const nilaiPersediaan = produkList.reduce((sum, p) => sum + (p.stok > 0 ? p.stok * p.hpp : 0), 0);
  const stokAman = produkList.length - menipis.length;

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
            <div class="kpi-value">${produkList.length}</div>
            <div class="kpi-sub">Produk dipantau</div>
          </div>
          <div class="kpi-card kpi-card--accent">
            <div class="kpi-label">Nilai Persediaan</div>
            <div class="kpi-value">${formatRupiah(nilaiPersediaan)}</div>
            <div class="kpi-sub">Total (Stok positif × HPP)</div>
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
            <h3 class="card-title" style="margin:0;">Semua Produk (${produkList.length})</h3>
            <div style="display:flex; align-items:center; gap:12px; flex:1; max-width:500px;">
              <input type="text" id="stok-cari-produk" placeholder="Cari produk atau SKU..." style="flex:1; min-width:160px;">
              <label style="display:flex; align-items:center; gap:6px; margin:0; cursor:pointer; white-space:nowrap;">
                <input type="checkbox" id="stok-filter-menipis">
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
              <tbody>
                ${produkList.length === 0 ? '<tr><td colspan="6" class="text-gray text-center" style="padding:2rem;">Belum ada produk aktif</td></tr>' : ''}
                ${produkList.map(p => `
                  <tr data-stok-row data-search="${escapeHtml((p.nama + ' ' + (p.barcode || '')).toLowerCase())}" data-menipis="${p.stok <= p.stokMin ? '1' : '0'}">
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
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;

  const searchInput = document.getElementById('stok-cari-produk');
  const filterMenipis = document.getElementById('stok-filter-menipis');
  const applyStokFilter = () => {
    const q = (searchInput?.value || '').trim().toLowerCase();
    const onlyLow = Boolean(filterMenipis?.checked);
    container.querySelectorAll('[data-stok-row]').forEach(tr => {
      const matchSearch = !q || tr.dataset.search.includes(q);
      const matchLow = !onlyLow || tr.dataset.menipis === '1';
      tr.style.display = matchSearch && matchLow ? '' : 'none';
    });
  };
  searchInput?.addEventListener('input', applyStokFilter);
  filterMenipis?.addEventListener('change', applyStokFilter);
}

window.showOpnameStok = async () => {
  const produkList = await listProduk({ aktif: true });

  const lastOpname = {};
  for (const p of produkList) {
    const mutasi = await riwayatMutasi(p.id, { limit: 50 });
    const opnameMove = mutasi.find(m => m.tipe === 'opname');
    lastOpname[p.id] = opnameMove ? opnameMove.tanggal : null;
  }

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
              <tbody>
                ${produkList.map(p => `
                  <tr id="row-${escapeHtml(p.id)}" data-opname-row data-search="${escapeHtml((p.nama + ' ' + (p.barcode || '')).toLowerCase())}">
                    <td style="font-weight:600; color:var(--text);">${escapeHtml(p.nama)}</td>
                    <td class="text-right">
                      <span id="stok-sistem-${escapeHtml(p.id)}" class="badge badge-info">${p.stok} ${escapeHtml(p.satuan)}</span>
                    </td>
                    <td style="width:120px;">
                      <input type="text" inputmode="numeric" id="input-${escapeHtml(p.id)}" class="num" value="${p.stok.toLocaleString('id-ID')}" style="width:100%; padding:7px 9px; text-align:right; font-weight:600;">
                    </td>
                    <td class="text-right num" id="selisih-${escapeHtml(p.id)}" style="font-weight:700;">-</td>
                    <td id="last-opname-${escapeHtml(p.id)}" style="font-size:12px; color:var(--text-soft);">
                      ${lastOpname[p.id] ? formatWaktu(lastOpname[p.id]) : '<span class="text-gray">Belum pernah</span>'}
                    </td>
                    <td>
                      <button id="btn-opname-${escapeHtml(p.id)}" class="primary btn-sm" data-action-global="simpan-opname" data-value="${escapeHtml(p.id)}" data-value2="${p.stok}" data-satuan="${escapeHtml(p.satuan)}">Simpan</button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;

  const opnameSearch = document.getElementById('opname-cari-produk');
  opnameSearch?.addEventListener('input', () => {
    const q = opnameSearch.value.trim().toLowerCase();
    container.querySelectorAll('[data-opname-row]').forEach(tr => {
      tr.style.display = !q || tr.dataset.search.includes(q) ? '' : 'none';
    });
  });

  produkList.forEach(p => {
    const input = document.getElementById(`input-${p.id}`);
    const selisihLabel = document.getElementById(`selisih-${p.id}`);
    const btn = document.getElementById(`btn-opname-${p.id}`);
    bindNumericInput(input);

    input.addEventListener('input', () => {
      const stokSistemNow = Number(btn?.dataset.value2 ?? p.stok);
      const stokBaru = readNumericInput(input) || 0;
      const selisih = stokBaru - stokSistemNow;
      selisihLabel.textContent = selisih > 0 ? `+${selisih}` : `${selisih}`;
      selisihLabel.style.color = selisih > 0 ? 'var(--ok)' : selisih < 0 ? 'var(--danger)' : 'var(--text-soft)';
    });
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
    if (btn) btn.dataset.value2 = String(stokBaru);
    const satuan = btn?.dataset.satuan || '';
    const sistemEl = document.getElementById(`stok-sistem-${produkId}`);
    if (sistemEl) sistemEl.textContent = `${stokBaru} ${satuan}`.trim();
    const selisihEl = document.getElementById(`selisih-${produkId}`);
    if (selisihEl) {
      selisihEl.textContent = 'Tersimpan';
      selisihEl.style.color = 'var(--ok)';
    }
    const lastEl = document.getElementById(`last-opname-${produkId}`);
    if (lastEl) lastEl.textContent = formatWaktu(Date.now());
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
