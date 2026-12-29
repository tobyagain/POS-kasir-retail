// UI Riwayat Penjualan (di tab Kasir, sub-view) — dukungan lintas shift & pencarian cepat
import { cariPenjualan, getPenjualan, voidPenjualan } from '../services/saleService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { buatReturPenjualan, listReturPenjualan, getReturBySale } from '../services/returnService.js';
import { hitungSisaBisaDiretur, hitungRingkasanRetur } from '../core/returns.js';
import { cetakStruk } from '../services/printService.js';
import { showInvoiceModal } from './invoice-modal.js';
import { escapeHtml, formatRupiah, formatWaktu, showToast } from './utils.js';

const RETUR_MODAL_ID = 'retur-penjualan-modal';

let activeScope = 'shift'; // 'shift' | 'today' | '7d' | 'all'
let searchQuery = '';
let searchTimer = null;
let currentShiftId = null;
let loadSeq = 0;

function getScopeDateRange(scope) {
  const now = new Date();
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  if (scope === 'today') {
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    return { dariTanggal: startOfToday, sampaiTanggal: endOfToday };
  }
  if (scope === '7d') {
    const start7d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0).getTime();
    return { dariTanggal: start7d, sampaiTanggal: endOfToday };
  }
  return { dariTanggal: null, sampaiTanggal: null };
}

function getScopeLabel(scope) {
  if (scope === 'shift') return 'Shift Aktif';
  if (scope === 'today') return 'Hari Ini';
  if (scope === '7d') return '7 Hari';
  return 'Semua Terbaru';
}

async function loadAndRenderRows() {
  const seq = ++loadSeq;
  const tbody = document.getElementById('riwayat-tbody');
  const statsEl = document.getElementById('riwayat-stats');
  if (!tbody) return;

  tbody.innerHTML = '<tr><td colspan="7" class="text-gray text-center" style="padding:1.5rem;">Memuat riwayat...</td></tr>';

  try {
    const shiftAktif = await getShiftTerbuka();
    currentShiftId = shiftAktif?.id || null;

    if (activeScope === 'shift' && !currentShiftId) {
      if (seq !== loadSeq) return;
      if (statsEl) statsEl.innerHTML = '<span class="badge badge-warning">Tidak ada shift aktif</span>';
      tbody.innerHTML = '<tr><td colspan="7" class="text-gray text-center" style="padding:2rem;">Tidak ada shift terbuka — pilih filter "Hari Ini" atau "Semua Terbaru"</td></tr>';
      return;
    }

    const { dariTanggal, sampaiTanggal } = getScopeDateRange(activeScope);
    const sales = await cariPenjualan({
      query: searchQuery,
      shiftId: activeScope === 'shift' ? currentShiftId : null,
      dariTanggal,
      sampaiTanggal,
      includeVoid: true,
      limit: 150
    });
    if (seq !== loadSeq) return;

    let relevantReturns = [];
    try {
      if (activeScope === 'shift' && currentShiftId) {
        // Ambil retur pada rentang mulai shift atau per saleId (retur lintas shift)
        relevantReturns = sales.length <= 40
          ? (await Promise.all(sales.map(s => getReturBySale(s.id)))).flat()
          : await listReturPenjualan({ dariTanggal: Math.min(...sales.map(s => Number(s.tanggal) || Date.now())) });
      } else if (dariTanggal || sampaiTanggal) {
        relevantReturns = await listReturPenjualan({ dariTanggal });
      } else if (sales.length <= 40) {
        relevantReturns = (await Promise.all(sales.map(s => getReturBySale(s.id)))).flat();
      } else {
        const minSaleTs = Math.min(...sales.map(s => Number(s.tanggal) || Date.now()));
        relevantReturns = await listReturPenjualan({ dariTanggal: minSaleTs });
      }
    } catch {
      relevantReturns = [];
    }
    if (seq !== loadSeq) return;

    const returnsBySale = new Map();
    const seenReturnIds = new Set();
    for (const r of relevantReturns) {
      if (!r?.saleId || (r.id && seenReturnIds.has(r.id))) continue;
      if (r.id) seenReturnIds.add(r.id);
      if (!returnsBySale.has(r.saleId)) returnsBySale.set(r.saleId, []);
      returnsBySale.get(r.saleId).push(r);
    }

    const validSales = sales.filter(s => !s.void);
    const voidCount = sales.length - validSales.length;
    const totalOmzet = validSales.reduce((sum, s) => sum + Number(s.totalNetto || 0), 0);

    if (statsEl) {
      statsEl.innerHTML = `
        <span class="badge badge-success">${validSales.length} Valid</span>
        ${voidCount > 0 ? `<span class="badge badge-danger">${voidCount} Void</span>` : ''}
        <span class="badge badge-info num">Omzet: ${formatRupiah(totalOmzet)}</span>
      `;
    }

    if (sales.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-gray text-center" style="padding:2rem;">Tidak ada transaksi cocok (${escapeHtml(getScopeLabel(activeScope))})</td></tr>`;
      return;
    }

    tbody.innerHTML = sales.map(s => {
      const isDelivery = s.tipeOrder === 'delivery' || Boolean(s.delivery);
      const namaPenerima = s.delivery?.nama ? escapeHtml(s.delivery.nama) : '';
      const ongkir = Number(s.ongkir || 0);
      const isSameActiveShift = Boolean(currentShiftId && s.shiftId === currentShiftId);
      const metodeStr = Array.isArray(s.pembayaran) ? s.pembayaran.map(p => p.metode).join(', ') : '-';
      const saleReturns = returnsBySale.get(s.id) || [];
      const hasReturn = saleReturns.length > 0;
      const totalRefunded = saleReturns.reduce((sum, r) => sum + Number(r.totalRefund || 0), 0);

      return `
        <tr ${s.void ? 'style="opacity:0.55;"' : ''}>
          <td style="font-weight:600; ${s.void ? 'text-decoration:line-through;' : ''}">
            <div>${escapeHtml(s.noStruk)}</div>
            <div style="margin-top:3px; display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:11px; font-weight:500;">
              ${isDelivery ? `<span class="badge badge-info" style="font-size:10px; padding:1px 6px;">Delivery</span>` : ''}
              ${isDelivery && namaPenerima ? `<span style="color:var(--text-soft);">${namaPenerima}</span>` : ''}
              ${hasReturn ? `<span class="badge badge-warning" style="font-size:10px; padding:1px 6px;" title="Sudah diretur ${saleReturns.length}x (${formatRupiah(totalRefunded)})">Retur ${saleReturns.length}x</span>` : ''}
            </div>
          </td>
          <td style="color:var(--text-soft); font-size:12.5px;">
            <div>${formatWaktu(s.tanggal)}</div>
            ${s.kasir ? `<div style="font-size:11px; color:var(--text-mute);">${escapeHtml(s.kasir)}</div>` : ''}
          </td>
          <td class="text-right">
            <div>${(s.items || []).length} item</div>
            ${isDelivery && ongkir > 0 ? `<div style="font-size:11px; color:var(--text-mute);">Ongkir ${formatRupiah(ongkir)}</div>` : ''}
          </td>
          <td class="text-right font-bold" style="${s.void ? 'text-decoration:line-through;' : ''}">${formatRupiah(s.totalNetto)}</td>
          <td style="text-transform:capitalize;">${escapeHtml(metodeStr)}</td>
          <td>${s.void ? `<span class="badge badge-danger" title="${escapeHtml(s.voidAlasan || '')}">VOID</span>` : (hasReturn ? '<span class="badge badge-warning">RETUR</span>' : '<span class="badge badge-success">OK</span>')}</td>
          <td>
            <div style="display:flex; gap:6px; white-space:nowrap; align-items:center;">
              ${isDelivery ? `<button class="secondary btn-sm" data-riwayat-invoice="${escapeHtml(s.id)}">Invoice</button>` : ''}
              <button class="secondary btn-sm" data-action-global="reprint" data-value="${escapeHtml(s.id)}">Cetak</button>
              ${!s.void ? `<button class="secondary btn-sm" data-riwayat-retur="${escapeHtml(s.id)}">Retur</button>` : ''}
              ${!s.void ? (
                isSameActiveShift
                  ? `<button class="secondary btn-danger btn-sm" data-action-global="void-transaksi" data-value="${escapeHtml(s.id)}" data-value2="${escapeHtml(s.noStruk)}">Void</button>`
                  : `<span class="badge badge-neutral" title="Void hanya berlaku untuk transaksi pada shift aktif">Shift Tutup</span>`
              ) : ''}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    if (seq !== loadSeq) return;
    tbody.innerHTML = `<tr><td colspan="7" class="text-red text-center" style="padding:1.5rem;">Gagal memuat riwayat: ${escapeHtml(err.message)}</td></tr>`;
  }
}

export async function showRiwayatPenjualan() {
  const shiftAktif = await getShiftTerbuka();
  currentShiftId = shiftAktif?.id || null;
  if (!shiftAktif && activeScope === 'shift') {
    activeScope = 'today';
  }

  const container = document.querySelector('[data-panel="kasir"]');
  if (!container) return;

  const scopes = [
    { key: 'shift', label: 'Shift Aktif' },
    { key: 'today', label: 'Hari Ini' },
    { key: '7d', label: '7 Hari' },
    { key: 'all', label: 'Semua Terbaru' }
  ];

  container.innerHTML = `
    <div id="riwayat-penjualan-root" class="page-shell">
      <div class="page-header">
        <div style="display:flex; align-items:center; gap:12px;">
          <button class="secondary" data-action-global="back-kasir">&larr; Kembali ke Kasir</button>
          <div>
            <h2 class="page-title">Riwayat Penjualan</h2>
            <div class="page-subtitle">${shiftAktif ? `Shift aktif: ${escapeHtml(shiftAktif.kasir)}` : 'Tidak ada shift aktif — mode lihat & cetak ulang'}</div>
          </div>
        </div>
        <div id="riwayat-stats" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;"></div>
      </div>

      <div class="riwayat-toolbar">
        <div class="riwayat-scope-group" role="group" aria-label="Filter rentang riwayat">
          ${scopes.map(sc => `
            <button type="button" class="riwayat-scope-btn ${activeScope === sc.key ? 'active' : ''}" data-riwayat-scope="${sc.key}">${sc.label}</button>
          `).join('')}
        </div>
        <input type="search" id="riwayat-search-input" value="${escapeHtml(searchQuery)}" placeholder="Cari no. struk atau pelanggan…" style="width:100%; max-width:300px; padding:8px 12px; font-size:13px;">
      </div>

      <div class="page-scroll">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>No. Struk</th>
                <th>Waktu</th>
                <th class="text-right">Item</th>
                <th class="text-right">Total</th>
                <th>Metode</th>
                <th>Status</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody id="riwayat-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const root = container.querySelector('#riwayat-penjualan-root');
  const searchInput = root.querySelector('#riwayat-search-input');

  searchInput?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchQuery = searchInput.value;
    searchTimer = setTimeout(() => {
      loadAndRenderRows();
    }, 150);
  });

  root.addEventListener('click', async (e) => {
    const scopeBtn = e.target.closest('[data-riwayat-scope]');
    if (scopeBtn) {
      activeScope = scopeBtn.dataset.riwayatScope;
      root.querySelectorAll('[data-riwayat-scope]').forEach((b) => {
        b.classList.toggle('active', b.dataset.riwayatScope === activeScope);
      });
      await loadAndRenderRows();
      return;
    }

    const returBtn = e.target.closest('[data-riwayat-retur]');
    if (returBtn) {
      await openReturModal(returBtn.dataset.riwayatRetur);
      return;
    }

    const btn = e.target.closest('[data-riwayat-invoice]');
    if (!btn) return;
    try {
      const sale = await getPenjualan(btn.dataset.riwayatInvoice);
      if (!sale) {
        showToast('Transaksi tidak ditemukan', 'error');
        return;
      }
      await showInvoiceModal(sale, { onCetakStruk: () => cetakStruk(sale) });
    } catch (err) {
      showToast('Gagal membuka invoice: ' + err.message, 'error');
    }
  });

  await loadAndRenderRows();
}

window.reprintStruk = async (saleId) => {
  try {
    const sale = await getPenjualan(saleId);
    if (!sale) {
      showToast('Transaksi tidak ditemukan', 'error');
      return;
    }
    await cetakStruk(sale);
  } catch (err) {
    showToast('Gagal cetak: ' + err.message, 'error');
  }
};

window.voidTransaksi = async (saleId, noStruk) => {
  const sale = await getPenjualan(saleId);
  if (!sale || sale.void) return;
  const alasan = prompt(`Void transaksi ${noStruk}?\n\nAlasan:`, 'Salah input');
  if (!alasan) return;

  const konfirm = confirm(`Yakin void ${noStruk}?\n\nStok akan dikembalikan, transaksi ditandai void (tidak dihapus).`);
  if (!konfirm) return;

  try {
    const refundSelesai = confirm(
      `Pembayaran ${formatRupiah(sale.totalNetto)} sudah dikembalikan ke pelanggan?\n\n` +
      `Tunai dikembalikan dari laci; refund digital diproses di kanal pembayarannya.`
    );
    if (!refundSelesai) return;

    await voidPenjualan(saleId, alasan, 'selesai');
    showToast(`Transaksi ${noStruk} dibatalkan`, 'warn');
    await loadAndRenderRows();
  } catch (err) {
    showToast('Gagal void: ' + err.message, 'error');
  }
};

async function openReturModal(saleId) {
  document.getElementById(RETUR_MODAL_ID)?.remove();

  const shiftAktif = await getShiftTerbuka();
  if (!shiftAktif) {
    showToast('Buka shift terlebih dahulu untuk memproses retur & refund', 'warn');
    return;
  }

  const [sale, existingReturns] = await Promise.all([
    getPenjualan(saleId),
    getReturBySale(saleId)
  ]);
  if (!sale || sale.void) {
    showToast('Transaksi tidak ditemukan atau sudah di-void', 'error');
    return;
  }

  const sisaList = hitungSisaBisaDiretur(sale, existingReturns);
  const canReturnAny = sisaList.some(it => it.sisaBisaRetur > 0);

  const overlay = document.createElement('div');
  overlay.id = RETUR_MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'ret-modal-title');

  overlay.innerHTML = `
    <div class="pos-modal" style="max-width:640px; width:100%;" data-modal-card>
      <div class="pos-modal-head">
        <div>
          <h2 id="ret-modal-title" class="pos-modal-title">Retur Penjualan: ${escapeHtml(sale.noStruk)}</h2>
          <div class="pos-modal-subtitle">Tanggal transaksi ${escapeHtml(formatWaktu(sale.tanggal))} &middot; Refund dicatat di shift aktif (${escapeHtml(shiftAktif.kasir)})</div>
        </div>
        <button type="button" class="pos-modal-close" data-ret-close aria-label="Tutup">&times;</button>
      </div>
      <div class="pos-modal-body" style="display:flex; flex-direction:column; gap:10px;">
        <div id="ret-error" class="inline-error" style="display:none;"></div>

        ${!canReturnAny ? `
          <div class="notice-info">Seluruh item pada transaksi ini sudah diretur penuh.</div>
        ` : `
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${sisaList.map((it, idx) => `
              <div class="ops-modal-item" data-ret-row="${idx}" data-produk-id="${escapeHtml(it.produkId)}">
                <div class="ops-modal-item-head">
                  <div>
                    <strong style="color:var(--text);">${escapeHtml(it.nama)}</strong>
                    <div style="font-size:12px; color:var(--text-soft);">
                      Qty Beli: <span class="num">${it.qtyBeli}</span> &middot;
                      Sudah Retur: <span class="num">${it.sudahRetur}</span> &middot;
                      Sisa: <strong class="num">${it.sisaBisaRetur}</strong> &middot;
                      Refund/unit: <span class="num">${formatRupiah(it.refundPerUnit)}</span>
                    </div>
                  </div>
                </div>
                <div class="ops-modal-item-grid">
                  <div>
                    <label style="font-size:11.5px;">Qty Retur</label>
                    <input type="number" min="0" max="${it.sisaBisaRetur}" step="1" value="0" data-ret-qty="${idx}" class="num" style="width:100%; padding:7px 9px; text-align:right; font-weight:700;" ${it.sisaBisaRetur <= 0 ? 'disabled' : ''}>
                  </div>
                  <div>
                    <label style="font-size:11.5px;">Kondisi Barang</label>
                    <select data-ret-kondisi="${idx}" style="width:100%; padding:7px 9px;" ${it.sisaBisaRetur <= 0 ? 'disabled' : ''}>
                      <option value="layak">Layak Jual (Kembali ke Stok)</option>
                      <option value="rusak">Rusak (Tidak Masuk Stok)</option>
                    </select>
                  </div>
                </div>
              </div>
            `).join('')}
          </div>

          <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:4px;">
            <div>
              <label for="ret-metode-refund">Metode Refund</label>
              <select id="ret-metode-refund" style="width:100%;">
                <option value="tunai">Tunai (Potong Laci Shift Aktif)</option>
                <option value="transfer">Transfer / Non-Tunai</option>
              </select>
            </div>
            <div>
              <label for="ret-alasan">Alasan Retur</label>
              <input type="text" id="ret-alasan" placeholder="Mis. salah ukuran / barang cacat" style="width:100%;">
            </div>
          </div>

          <div class="ops-summary-box">
            <span>Estimasi Total Refund</span>
            <span id="ret-total-preview" class="num" style="font-size:18px;">Rp 0</span>
          </div>
        `}
      </div>
      <div class="pos-modal-foot">
        <div class="pos-modal-foot-left"></div>
        <div class="pos-modal-foot-right">
          <button type="button" class="secondary" data-ret-close>Tutup <span class="shortcut-hint">Esc</span></button>
          ${canReturnAny ? `<button type="button" class="primary" id="ret-btn-submit">Simpan Retur</button>` : ''}
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  const errEl = overlay.querySelector('#ret-error');
  const previewEl = overlay.querySelector('#ret-total-preview');
  const submitBtn = overlay.querySelector('#ret-btn-submit');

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

  const collectItems = () => {
    const out = [];
    overlay.querySelectorAll('[data-ret-row]').forEach((row) => {
      const idx = row.dataset.retRow;
      const qtyInput = row.querySelector(`[data-ret-qty="${idx}"]`);
      const kondisiSel = row.querySelector(`[data-ret-kondisi="${idx}"]`);
      const qty = Math.max(0, Math.floor(Number(qtyInput?.value || 0)));
      if (qty > 0) {
        out.push({
          produkId: row.dataset.produkId,
          qty,
          kondisi: kondisiSel?.value === 'rusak' ? 'rusak' : 'layak'
        });
      }
    });
    return out;
  };

  const refreshPreview = () => {
    if (!errEl || !previewEl) return;
    errEl.style.display = 'none';
    const items = collectItems();
    if (items.length === 0) {
      previewEl.textContent = 'Rp 0';
      return;
    }
    try {
      const ringkasan = hitungRingkasanRetur({ sale, returnItems: items, existingReturns });
      previewEl.textContent = formatRupiah(ringkasan.totalRefund);
    } catch (err) {
      previewEl.textContent = 'Rp 0';
      errEl.textContent = err.message;
      errEl.style.display = 'block';
    }
  };

  overlay.addEventListener('input', (e) => {
    if (e.target.closest('[data-ret-qty], [data-ret-kondisi]')) refreshPreview();
  });
  overlay.addEventListener('change', (e) => {
    if (e.target.closest('[data-ret-kondisi]')) refreshPreview();
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-ret-close]')) close();
  });

  submitBtn?.addEventListener('click', async () => {
    const items = collectItems();
    if (items.length === 0) {
      errEl.textContent = 'Isi minimal 1 item dengan Qty Retur > 0.';
      errEl.style.display = 'block';
      return;
    }
    const metodeRefund = overlay.querySelector('#ret-metode-refund')?.value || 'tunai';
    const alasan = overlay.querySelector('#ret-alasan')?.value.trim() || 'Retur pelanggan';
    submitBtn.disabled = true;
    try {
      const saved = await buatReturPenjualan({
        saleId: sale.id,
        shiftId: shiftAktif.id,
        items,
        metodeRefund,
        alasan,
        kasir: shiftAktif.kasir
      });
      close();
      showToast(`Retur ${saved.noRetur} tersimpan (refund ${formatRupiah(saved.totalRefund)})`, 'success');
      await loadAndRenderRows();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
      submitBtn.disabled = false;
    }
  });
}

window.showRiwayatPenjualan = showRiwayatPenjualan;
