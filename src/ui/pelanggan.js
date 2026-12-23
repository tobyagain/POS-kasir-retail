// UI Pelanggan (CRM & Repeat Order) — split 2-column layout, pagination 50, event delegation
import {
  listPelanggan,
  cariPelanggan,
  upsertPelanggan,
  hapusPelanggan,
  importPelangganBulk,
  getRiwayatPelanggan
} from '../services/customerService.js';
import { parseImportPelanggan } from '../core/importPelanggan.js';
import { buildWaUrl, formatPhoneToWa } from '../core/whatsapp.js';
import { openExternalUrl } from '../services/desktopBridge.js';
import { escapeHtml, formatRupiah, formatWaktu, showToast } from './utils.js';

const PAGE_STEP = 50;
const SEARCH_DEBOUNCE_MS = 100;
const MODAL_ID = 'pelanggan-modal';

let totalPelanggan = 0;
let currentQuery = '';
let pageLimit = PAGE_STEP;
let currentRows = [];
let hasMoreRows = false;
let selectedId = null;
let selectedCustomer = null;
let historyByKey = new Map();
let searchSeq = 0;
let historySeq = 0;
let searchTimer = null;
let pendingImportRecords = [];
let modalEscBound = false;

function getPanel() {
  return document.querySelector('[data-panel="pelanggan"]');
}

function closePelangganModal() {
  document.getElementById(MODAL_ID)?.remove();
  pendingImportRecords = [];
}

function bindModalEscListener() {
  if (modalEscBound) return;
  modalEscBound = true;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const modal = document.getElementById(MODAL_ID);
    if (!modal) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    closePelangganModal();
  }, true);
}

function updateHeaderTotal() {
  const el = document.getElementById('pelanggan-total-count');
  if (el) el.textContent = String(totalPelanggan.toLocaleString('id-ID'));
}

function summarizeItems(items) {
  if (!Array.isArray(items) || items.length === 0) return '-';
  const parts = items.slice(0, 3).map((it) => `${Number(it.qty || 0)}x ${it.nama || 'Produk'}`);
  if (items.length > 3) parts.push(`+${items.length - 3} item lainnya`);
  return parts.join(', ');
}

function getOrderDocNo(order) {
  return order?.noStruk || order?.noOrder || order?.delivery?.noOrder || 'ORDER';
}

function renderListRows() {
  const listEl = document.getElementById('pelanggan-list');
  const metaEl = document.getElementById('pelanggan-list-meta');
  if (!listEl) return;

  if (metaEl) {
    if (currentQuery.trim()) {
      metaEl.textContent = `Menampilkan ${currentRows.length}${hasMoreRows ? '+' : ''} hasil untuk "${currentQuery.trim()}"`;
    } else {
      metaEl.textContent = `Menampilkan ${currentRows.length} dari ${totalPelanggan.toLocaleString('id-ID')} pelanggan`;
    }
  }

  if (currentRows.length === 0) {
    listEl.innerHTML = `
      <div class="pelanggan-empty">
        <div style="font-weight:600; color:var(--text-soft); margin-bottom:4px;">
          ${currentQuery.trim() ? 'Pelanggan tidak ditemukan' : 'Belum ada data pelanggan'}
        </div>
        <div style="font-size:12.5px; color:var(--text-mute);">
          ${currentQuery.trim()
            ? 'Coba kata kunci nama, nomor HP, atau alamat lain.'
            : 'Klik "+ Tambah Pelanggan" atau "Import CSV/JSON" untuk mulai.'}
        </div>
      </div>
    `;
    return;
  }

  const rowsHtml = currentRows.map((c) => {
    const isActive = c.id === selectedId;
    const alamatShort = String(c.alamat || '').trim();
    return `
      <button type="button" class="pelanggan-row${isActive ? ' active' : ''}" data-action-pelanggan="select" data-customer-id="${escapeHtml(c.id)}">
        <div class="pelanggan-row-head">
          <span class="pelanggan-row-name">${escapeHtml(c.nama)}</span>
          <span class="pelanggan-row-phone num">${escapeHtml(c.telepon || '-')}</span>
        </div>
        <div class="pelanggan-row-addr">${escapeHtml(alamatShort && alamatShort !== '-' ? alamatShort : 'Alamat belum diisi')}</div>
      </button>
    `;
  }).join('');

  const moreBtnHtml = hasMoreRows
    ? `<button type="button" class="secondary pelanggan-load-more" data-action-pelanggan="load-more">Muat ${PAGE_STEP} Lagi</button>`
    : '';

  listEl.innerHTML = rowsHtml + moreBtnHtml;
}

function renderDetailPlaceholder(message = 'Pilih pelanggan di daftar sebelah kiri untuk melihat detail & riwayat order.') {
  const detailEl = document.getElementById('pelanggan-detail');
  if (!detailEl) return;
  detailEl.innerHTML = `
    <div class="pelanggan-detail-empty">
      <div style="font-weight:600; color:var(--text-soft); margin-bottom:4px;">Detail Pelanggan</div>
      <div style="font-size:13px; color:var(--text-mute);">${escapeHtml(message)}</div>
    </div>
  `;
}

function renderHistoryItemsHtml(sales, pendingOrders) {
  historyByKey = new Map();
  const combined = [];

  for (const o of pendingOrders) {
    const key = `pending:${o.id}`;
    historyByKey.set(key, o);
    combined.push({ key, type: 'pending', order: o, tanggal: Number(o.tanggal || 0) });
  }
  for (const s of sales) {
    const key = `sale:${s.id}`;
    historyByKey.set(key, s);
    combined.push({ key, type: 'sale', order: s, tanggal: Number(s.tanggal || 0) });
  }
  combined.sort((a, b) => b.tanggal - a.tanggal);

  if (combined.length === 0) {
    return `
      <div style="padding:1.25rem; text-align:center; color:var(--text-mute); font-size:13px; border:1px dashed var(--border); border-radius:8px;">
        Belum ada riwayat order untuk pelanggan ini.
      </div>
    `;
  }

  return combined.map((entry) => {
    const o = entry.order;
    const isPending = entry.type === 'pending';
    const docNo = getOrderDocNo(o);
    const badgeHtml = isPending
      ? '<span class="badge badge-danger">Belum Bayar</span>'
      : '<span class="badge badge-success">Lunas</span>';
    const waktuText = o.tanggal ? formatWaktu(o.tanggal) : '-';
    const total = Number(o.totalNetto || 0);
    const itemText = summarizeItems(o.items);
    const kurirText = o.delivery?.kurir ? ` · ${escapeHtml(o.delivery.kurir)}` : '';

    return `
      <div class="pelanggan-order-card">
        <div class="pelanggan-order-main">
          <div class="pelanggan-order-top">
            <span class="mono-code">${escapeHtml(docNo)}</span>
            ${badgeHtml}
            <span style="font-size:12px; color:var(--text-mute);">${escapeHtml(waktuText)}${kurirText}</span>
          </div>
          <div class="pelanggan-order-items">${escapeHtml(itemText)}</div>
        </div>
        <div class="pelanggan-order-aside">
          <div class="num" style="font-weight:700; color:var(--text);">${formatRupiah(total)}</div>
          <button type="button" class="primary btn-sm" data-action-pelanggan="repeat-order" data-order-key="${escapeHtml(entry.key)}">
            Pesan Lagi
          </button>
        </div>
      </div>
    `;
  }).join('');
}

async function renderDetail(customer) {
  const detailEl = document.getElementById('pelanggan-detail');
  if (!detailEl) return;

  if (!customer) {
    renderDetailPlaceholder();
    return;
  }

  const seq = ++historySeq;
  const waDigits = formatPhoneToWa(customer.telepon);
  const waHref = waDigits ? buildWaUrl(customer.telepon, '') : '';
  const alamatText = String(customer.alamat || '').trim();
  const catatanText = String(customer.catatan || '').trim();

  detailEl.innerHTML = `
    <div class="pelanggan-detail-head">
      <div style="min-width:0;">
        <h3 class="pelanggan-detail-name">${escapeHtml(customer.nama)}</h3>
        <div class="pelanggan-detail-phone">
          <span class="num">${escapeHtml(customer.telepon || 'No. HP belum diisi')}</span>
          ${waHref ? `<button type="button" class="secondary btn-sm pelanggan-wa-link" data-action-pelanggan="open-wa" data-wa-url="${escapeHtml(waHref)}">Buka WA</button>` : ''}
        </div>
      </div>
      <div class="pelanggan-detail-actions">
        <button type="button" class="secondary btn-sm" data-action-pelanggan="edit">Edit</button>
        <button type="button" class="secondary btn-danger btn-sm" data-action-pelanggan="confirm-delete">Hapus</button>
      </div>
    </div>

    <div class="pelanggan-detail-meta">
      <div>
        <div class="pelanggan-meta-label">Alamat</div>
        <div class="pelanggan-meta-val">${escapeHtml(alamatText && alamatText !== '-' ? alamatText : 'Belum diisi')}</div>
      </div>
      ${catatanText ? `
      <div>
        <div class="pelanggan-meta-label">Catatan</div>
        <div class="pelanggan-meta-val">${escapeHtml(catatanText)}</div>
      </div>` : ''}
    </div>

    <div class="pelanggan-kpi-grid" id="pelanggan-kpi-grid">
      <div class="pelanggan-kpi-card">
        <div class="pelanggan-meta-label">Total Belanja</div>
        <div class="pelanggan-kpi-val num" id="pelanggan-kpi-belanja">-</div>
      </div>
      <div class="pelanggan-kpi-card">
        <div class="pelanggan-meta-label">Jumlah Order</div>
        <div class="pelanggan-kpi-val num" id="pelanggan-kpi-order">-</div>
      </div>
    </div>

    <div class="pelanggan-history-section">
      <div class="pelanggan-history-head">
        <h4 style="margin:0; font-size:14px; color:var(--text);">Riwayat Order</h4>
        <span id="pelanggan-history-meta" style="font-size:12px; color:var(--text-mute);">Memuat riwayat…</span>
      </div>
      <div class="pelanggan-history-list" id="pelanggan-history-list">
        <div style="padding:1rem; color:var(--text-mute); font-size:13px;">Memuat riwayat transaksi…</div>
      </div>
    </div>
  `;

  try {
    const riwayat = await getRiwayatPelanggan(customer);
    if (seq !== historySeq) return;

    const kpiBelanja = document.getElementById('pelanggan-kpi-belanja');
    const kpiOrder = document.getElementById('pelanggan-kpi-order');
    const histMeta = document.getElementById('pelanggan-history-meta');
    const histList = document.getElementById('pelanggan-history-list');

    if (kpiBelanja) kpiBelanja.textContent = formatRupiah(riwayat.totalBelanja);
    if (kpiOrder) kpiOrder.textContent = `${riwayat.jumlahOrder} lunas${riwayat.pendingOrders.length > 0 ? ` · ${riwayat.pendingOrders.length} pending` : ''}`;
    if (histMeta) {
      const totalItems = riwayat.sales.length + riwayat.pendingOrders.length;
      histMeta.textContent = `${totalItems} transaksi`;
    }
    if (histList) {
      histList.innerHTML = renderHistoryItemsHtml(riwayat.sales, riwayat.pendingOrders);
    }
  } catch (err) {
    if (seq !== historySeq) return;
    const histList = document.getElementById('pelanggan-history-list');
    if (histList) {
      histList.innerHTML = `<div class="notice-danger" style="font-size:13px;">Gagal memuat riwayat: ${escapeHtml(err.message)}</div>`;
    }
  }
}

async function loadCustomers({ refreshTotal = false, preserveSelection = true } = {}) {
  const seq = ++searchSeq;
  if (refreshTotal) {
    const all = await listPelanggan();
    if (seq !== searchSeq) return;
    totalPelanggan = all.length;
    updateHeaderTotal();
  }

  const fetched = await cariPelanggan(currentQuery, pageLimit + 1);
  if (seq !== searchSeq) return;

  hasMoreRows = fetched.length > pageLimit;
  currentRows = hasMoreRows ? fetched.slice(0, pageLimit) : fetched;

  if (preserveSelection && selectedId) {
    const found = currentRows.find((c) => c.id === selectedId);
    if (found) {
      selectedCustomer = found;
    } else if (!currentQuery.trim() && currentRows.length > 0 && !selectedCustomer) {
      selectedId = currentRows[0].id;
      selectedCustomer = currentRows[0];
    }
  } else if (currentRows.length > 0) {
    selectedId = currentRows[0].id;
    selectedCustomer = currentRows[0];
  } else {
    selectedId = null;
    selectedCustomer = null;
  }

  renderListRows();
  if (selectedCustomer) {
    await renderDetail(selectedCustomer);
  } else {
    renderDetailPlaceholder(
      currentRows.length === 0 ? 'Tidak ada pelanggan yang dipilih.' : undefined
    );
  }
}

function openCustomerFormModal(customer = null) {
  closePelangganModal();
  const isEdit = Boolean(customer?.id);

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'plg-modal-title');

  overlay.innerHTML = `
    <div class="pos-modal" style="max-width:500px; width:100%;" data-modal-card>
      <div class="pos-modal-head">
        <h2 id="plg-modal-title" class="pos-modal-title">${isEdit ? 'Edit Pelanggan' : 'Tambah Pelanggan Baru'}</h2>
        <button type="button" class="pos-modal-close" data-plg-modal-close aria-label="Tutup">&times;</button>
      </div>
      <div class="pos-modal-body">
        <div id="plg-form-error" class="inline-error" style="display:none; margin-bottom:10px;"></div>
        <form id="plg-form">
          <div>
            <label for="plg-input-nama">Nama Pelanggan <span class="text-red">*</span></label>
            <input type="text" id="plg-input-nama" name="nama" value="${escapeHtml(customer?.nama || '')}" required placeholder="Nama lengkap pelanggan" style="width:100%;">
          </div>
          <div class="mt-1">
            <label for="plg-input-telepon">No. HP / WhatsApp</label>
            <input type="text" id="plg-input-telepon" name="telepon" value="${escapeHtml(customer?.telepon || '')}" placeholder="Contoh: 081234567890" style="width:100%;">
          </div>
          <div class="mt-1">
            <label for="plg-input-alamat">Alamat <span class="text-red">*</span></label>
            <textarea id="plg-input-alamat" name="alamat" rows="3" required placeholder="Alamat lengkap pengiriman" style="width:100%;">${escapeHtml(customer?.alamat && customer.alamat !== '-' ? customer.alamat : '')}</textarea>
          </div>
          <div class="mt-1">
            <label for="plg-input-catatan">Catatan</label>
            <input type="text" id="plg-input-catatan" name="catatan" value="${escapeHtml(customer?.catatan || '')}" placeholder="Catatan tambahan (opsional)" style="width:100%;">
          </div>
          <div class="flex gap-1 mt-2">
            <button type="submit" class="primary" id="plg-btn-save" style="flex:1;">${isEdit ? 'Simpan Perubahan' : 'Simpan Pelanggan'}</button>
            <button type="button" class="secondary" data-plg-modal-close>Batal</button>
          </div>
        </form>
      </div>
    </div>
  `;

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-plg-modal-close]')) {
      closePelangganModal();
    }
  });

  document.body.appendChild(overlay);
  document.getElementById('plg-input-nama')?.focus();

  const form = document.getElementById('plg-form');
  const errEl = document.getElementById('plg-form-error');
  const saveBtn = document.getElementById('plg-btn-save');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nama = form.nama.value.trim();
    const telepon = form.telepon.value.trim();
    const alamat = form.alamat.value.trim();
    const catatan = form.catatan.value.trim();

    if (!nama) {
      errEl.textContent = 'Nama pelanggan wajib diisi.';
      errEl.style.display = 'block';
      form.nama.focus();
      return;
    }
    if (!alamat) {
      errEl.textContent = 'Alamat pengiriman wajib diisi.';
      errEl.style.display = 'block';
      form.alamat.focus();
      return;
    }

    errEl.style.display = 'none';
    saveBtn.disabled = true;
    saveBtn.textContent = 'Menyimpan…';

    try {
      const saved = await upsertPelanggan({
        id: isEdit ? customer.id : undefined,
        nama,
        telepon,
        alamat,
        catatan
      });
      closePelangganModal();
      selectedId = saved.id;
      selectedCustomer = saved;
      showToast(isEdit ? 'Data pelanggan diperbarui' : 'Pelanggan baru ditambahkan', 'success');
      await loadCustomers({ refreshTotal: true, preserveSelection: true });
    } catch (err) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit ? 'Simpan Perubahan' : 'Simpan Pelanggan';
    }
  });
}

function openDeleteConfirmModal(customer) {
  if (!customer?.id) return;
  closePelangganModal();

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'plg-del-title');

  overlay.innerHTML = `
    <div class="pos-modal" style="max-width:420px; width:100%;" data-modal-card>
      <div class="pos-modal-head">
        <h2 id="plg-del-title" class="pos-modal-title">Hapus Pelanggan</h2>
        <button type="button" class="pos-modal-close" data-plg-modal-close aria-label="Tutup">&times;</button>
      </div>
      <div class="pos-modal-body">
        <p style="margin:0 0 1rem 0; font-size:14px; color:var(--text-soft); line-height:1.5;">
          Hapus pelanggan <strong style="color:var(--text);">${escapeHtml(customer.nama)}</strong>? Riwayat transaksi lama tetap aman dan tidak ikut terhapus.
        </p>
        <div id="plg-del-error" class="inline-error" style="display:none; margin-bottom:10px;"></div>
        <div class="flex gap-1">
          <button type="button" class="secondary btn-danger" id="plg-btn-confirm-del" style="flex:1;">Ya, Hapus</button>
          <button type="button" class="secondary" data-plg-modal-close style="flex:1;">Batal</button>
        </div>
      </div>
    </div>
  `;

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-plg-modal-close]')) {
      closePelangganModal();
    }
  });

  document.body.appendChild(overlay);

  document.getElementById('plg-btn-confirm-del')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const errEl = document.getElementById('plg-del-error');
    btn.disabled = true;
    btn.textContent = 'Menghapus…';
    try {
      await hapusPelanggan(customer.id);
      closePelangganModal();
      if (selectedId === customer.id) {
        selectedId = null;
        selectedCustomer = null;
      }
      showToast('Pelanggan berhasil dihapus', 'warn');
      await loadCustomers({ refreshTotal: true, preserveSelection: false });
    } catch (err) {
      errEl.textContent = 'Gagal menghapus: ' + err.message;
      errEl.style.display = 'block';
      btn.disabled = false;
      btn.textContent = 'Ya, Hapus';
    }
  });
}

function openImportModal() {
  closePelangganModal();
  pendingImportRecords = [];

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'plg-import-title');

  overlay.innerHTML = `
    <div class="pos-modal" style="max-width:680px; width:100%;" data-modal-card>
      <div class="pos-modal-head">
        <div>
          <h2 id="plg-import-title" class="pos-modal-title">Import Pelanggan CSV / JSON</h2>
          <div class="pos-modal-subtitle">Duplikat berdasarkan no. HP atau nama akan diperbarui otomatis tanpa menghapus alamat lengkap yang sudah ada.</div>
        </div>
        <button type="button" class="pos-modal-close" data-plg-modal-close aria-label="Tutup">&times;</button>
      </div>
      <div class="pos-modal-body">
        <div class="notice-info mb-2" style="font-size:12.5px; line-height:1.5;">
          Kolom yang dikenali otomatis: <code>nama</code> / <code>name</code>, <code>telepon</code> / <code>hp</code> / <code>wa</code>, <code>alamat</code> / <code>address</code>, <code>kota</code>, <code>catatan</code>. Mendukung delimiter koma, titik koma, tab, dan format array JSON.
        </div>
        <div class="file-dropzone mb-2">
          <label for="plg-import-file" style="margin-bottom:8px; cursor:pointer;">Pilih file CSV, TSV, atau JSON</label>
          <input type="file" id="plg-import-file" accept=".csv,.tsv,.json,.txt,text/csv,application/json">
        </div>
        <div id="plg-import-preview"></div>
      </div>
    </div>
  `;

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-plg-modal-close]')) {
      closePelangganModal();
    }
  });

  document.body.appendChild(overlay);

  const fileInput = document.getElementById('plg-import-file');
  const previewEl = document.getElementById('plg-import-preview');

  fileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let valid = [];
    let errors = [];
    try {
      const text = await file.text();
      ({ valid, errors } = parseImportPelanggan(text, file.name));
    } catch (err) {
      pendingImportRecords = [];
      previewEl.innerHTML = `
        <div class="notice-danger" style="font-size:13px;">
          Gagal membaca atau memproses file import: ${escapeHtml(err?.message || 'Error tidak diketahui')}
        </div>
      `;
      return;
    }
    pendingImportRecords = valid;

    if (valid.length === 0) {
      previewEl.innerHTML = `
        <div class="notice-danger" style="font-size:13px;">
          ${errors.length > 0
            ? errors.slice(0, 10).map((er) => `<div>Baris ${escapeHtml(er.row)}: ${escapeHtml(er.reason)}</div>`).join('')
            : 'Tidak ada data pelanggan valid yang ditemukan.'}
        </div>
      `;
      return;
    }

    const sample = valid.slice(0, 8);
    previewEl.innerHTML = `
      <div class="mb-2" style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; font-size:13.5px;">
        <strong style="color:var(--ok);">${valid.length.toLocaleString('id-ID')} pelanggan siap diimport</strong>
        ${errors.length > 0 ? `<span class="badge badge-danger">${errors.length} baris dilewati</span>` : ''}
      </div>
      ${errors.length > 0 ? `
        <div class="notice-danger mb-2" style="font-size:12px; max-height:90px; overflow-y:auto;">
          ${errors.slice(0, 8).map((er) => `<div>Baris ${escapeHtml(er.row)}: ${escapeHtml(er.reason)}</div>`).join('')}
          ${errors.length > 8 ? `<div>… dan ${errors.length - 8} error lainnya</div>` : ''}
        </div>` : ''}
      <div class="table-wrap mb-2" style="max-height:220px;">
        <table style="font-size:12.5px;">
          <thead>
            <tr>
              <th>Nama</th>
              <th>HP / WA</th>
              <th>Alamat</th>
            </tr>
          </thead>
          <tbody>
            ${sample.map((r) => `
              <tr>
                <td style="font-weight:600;">${escapeHtml(r.nama)}</td>
                <td class="num">${escapeHtml(r.telepon || '-')}</td>
                <td>${escapeHtml(r.alamat)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      ${valid.length > sample.length ? `<div style="font-size:12px; color:var(--text-mute); margin-bottom:10px;">Menampilkan ${sample.length} dari ${valid.length.toLocaleString('id-ID')} baris.</div>` : ''}
      <div class="flex gap-1">
        <button type="button" class="primary" id="plg-btn-run-import" style="flex:1;">Import ${valid.length.toLocaleString('id-ID')} Pelanggan</button>
        <button type="button" class="secondary" data-plg-modal-close>Batal</button>
      </div>
    `;

    document.getElementById('plg-btn-run-import')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Mengimport…';
      try {
        const res = await importPelangganBulk(pendingImportRecords);
        showToast(
          `Import selesai: ${res.baru} baru, ${res.diperbarui} diperbarui${res.dilewati > 0 ? `, ${res.dilewati} dilewati` : ''}`,
          'success'
        );
        closePelangganModal();
        pageLimit = PAGE_STEP;
        await loadCustomers({ refreshTotal: true, preserveSelection: true });
      } catch (err) {
        showToast('Gagal import pelanggan: ' + err.message, 'error');
        btn.disabled = false;
        btn.textContent = `Import ${valid.length.toLocaleString('id-ID')} Pelanggan`;
      }
    });
  });
}

function bindPelangganDelegation() {
  const panel = getPanel();
  if (!panel || panel.dataset.pelangganBound === '1') return;
  panel.dataset.pelangganBound = '1';

  panel.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action-pelanggan]');
    if (!btn) return;
    const action = btn.dataset.actionPelanggan;

    if (action === 'add') {
      openCustomerFormModal(null);
      return;
    }
    if (action === 'open-wa') {
      const waUrl = btn.dataset.waUrl;
      if (!waUrl) return;
      try {
        await openExternalUrl(waUrl);
      } catch (err) {
        showToast('Gagal membuka WhatsApp: ' + err.message, 'error');
      }
      return;
    }
    if (action === 'import') {
      openImportModal();
      return;
    }
    if (action === 'edit') {
      if (selectedCustomer) openCustomerFormModal(selectedCustomer);
      return;
    }
    if (action === 'confirm-delete') {
      if (selectedCustomer) openDeleteConfirmModal(selectedCustomer);
      return;
    }
    if (action === 'select') {
      const id = btn.dataset.customerId;
      const found = currentRows.find((c) => c.id === id);
      if (!found) return;
      selectedId = found.id;
      selectedCustomer = found;
      panel.querySelectorAll('.pelanggan-row').forEach((el) => {
        el.classList.toggle('active', el.dataset.customerId === id);
      });
      await renderDetail(found);
      return;
    }
    if (action === 'load-more') {
      pageLimit += PAGE_STEP;
      await loadCustomers({ refreshTotal: false, preserveSelection: true });
      return;
    }
    if (action === 'repeat-order') {
      const key = btn.dataset.orderKey;
      const order = historyByKey.get(key);
      if (!order) {
        showToast('Data order tidak ditemukan', 'error');
        return;
      }
      if (typeof window.loadRepeatOrderToKasir === 'function') {
        await window.loadRepeatOrderToKasir(order);
      } else {
        showToast('Fitur Pesan Lagi belum tersedia di layar Kasir', 'warn');
      }
    }
  });
}

function bindSearchInput() {
  const input = document.getElementById('pelanggan-search');
  if (!input) return;

  input.addEventListener('input', () => {
    currentQuery = input.value;
    pageLimit = PAGE_STEP;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      loadCustomers({ refreshTotal: false, preserveSelection: true }).catch((err) => {
        showToast('Gagal mencari pelanggan: ' + err.message, 'error');
      });
    }, SEARCH_DEBOUNCE_MS);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = '';
      currentQuery = '';
      pageLimit = PAGE_STEP;
      loadCustomers({ refreshTotal: false, preserveSelection: true }).catch(() => {});
    }
  });
}

export async function initPelangganUI() {
  const panel = getPanel();
  if (!panel) return;

  bindModalEscListener();
  bindPelangganDelegation();

  panel.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div>
          <h2 class="page-title">Pelanggan (<span id="pelanggan-total-count">0</span>)</h2>
          <div class="page-subtitle">Database pelanggan, riwayat order, dan pesan ulang cepat ke Kasir</div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="secondary" data-action-pelanggan="import">Import CSV/JSON</button>
          <button type="button" class="primary" data-action-pelanggan="add">+ Tambah Pelanggan</button>
        </div>
      </div>

      <div class="pelanggan-shell">
        <section class="pelanggan-sidebar card" aria-label="Daftar pelanggan">
          <div class="pelanggan-search-wrap">
            <input
              type="text"
              id="pelanggan-search"
              autocomplete="off"
              value="${escapeHtml(currentQuery)}"
              placeholder="Cari nama, no. HP/WA, atau alamat…"
              style="width:100%;">
            <div id="pelanggan-list-meta" class="pelanggan-list-meta">Memuat daftar pelanggan…</div>
          </div>
          <div class="pelanggan-list" id="pelanggan-list"></div>
        </section>

        <section class="pelanggan-detail card" id="pelanggan-detail" aria-label="Detail pelanggan">
          <div class="pelanggan-detail-empty">
            <div style="font-size:13px; color:var(--text-mute);">Memuat data pelanggan…</div>
          </div>
        </section>
      </div>
    </div>
  `;

  bindSearchInput();

  try {
    await loadCustomers({ refreshTotal: true, preserveSelection: true });
  } catch (err) {
    showToast('Gagal memuat pelanggan: ' + err.message, 'error');
    renderDetailPlaceholder('Terjadi kesalahan saat memuat data pelanggan.');
  }
}

window.initPelangganUI = initPelangganUI;
