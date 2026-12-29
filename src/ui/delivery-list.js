// UI Daftar Delivery Order (sub-view di dalam [data-panel="kasir"])
import {
  listDeliverySemua,
  getPendingDelivery,
  lunasiPendingDelivery,
  batalkanPendingDelivery
} from '../services/deliveryOrderService.js';
import { getPenjualan, updateStatusDelivery } from '../services/saleService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { cetakStruk, cetakLabelPengiriman } from '../services/printService.js';
import { validateCheckout, hitungKembalianTunai } from '../core/checkout.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { showInvoiceModal } from './invoice-modal.js';
import { parseImportPelanggan } from '../core/importPelanggan.js';
import { importPelangganBulk } from '../services/customerService.js';
import { listHeldOrders, deleteHeldOrder } from '../services/holdOrderService.js';
import { formatJam } from './utils.js';
import { buildWaOrderMessage, buildWaUrl, formatPhoneToWa } from '../core/whatsapp.js';
import { getByKey } from '../data/db.js';
import { openExternalUrl } from '../services/desktopBridge.js';

let activeFilter = 'semua'; // 'semua' | 'belum_bayar' | 'hold' | 'diproses' | 'dikirim' | 'selesai'
let searchQuery = '';
let cachedData = { pending: [], paid: [] };
let cachedToko = { nama: 'Toko Saya', alamat: '', telp: '', rekening: '' };
let inlineFeedback = null; // { type: 'ok' | 'error', text: string }

const DLV_MODAL_ID = 'delivery-action-modal';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRupiah(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
}

function formatTanggalWaktu(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function hitungTotalOrder(record) {
  if (typeof record?.totalNetto === 'number' && !Number.isNaN(record.totalNetto)) {
    return record.totalNetto;
  }
  const subtotal = (record?.items || []).reduce((s, it) => s + Number(it.subtotal || 0), 0);
  const diskon = Number(record?.diskonNota || 0);
  const ongkir = Number(record?.ongkir || 0);
  return Math.max(0, subtotal - diskon) + ongkir;
}

function normalizeEntry(record, kind) {
  const dlv = record?.delivery || {};
  const isPending = kind === 'pending';
  const statusKey = isPending ? 'belum_bayar' : (dlv.statusKirim || 'diproses');
  const noDokumen = isPending ? (record.noOrder || record.id) : (record.noStruk || record.id);
  const timestamp = record.tanggal || record.dibuat || 0;
  return {
    kind,
    id: record.id,
    noDokumen,
    timestamp,
    statusKey,
    totalTagihan: hitungTotalOrder(record),
    ongkir: Number(record.ongkir || 0),
    diskonNota: Number(record.diskonNota || 0),
    items: Array.isArray(record.items) ? record.items : [],
    pembayaran: Array.isArray(record.pembayaran) ? record.pembayaran : [],
    delivery: dlv,
    raw: record
  };
}

function getAllEntries() {
  const pending = (cachedData.pending || []).map(r => normalizeEntry(r, 'pending'));
  const paid = (cachedData.paid || []).map(r => normalizeEntry(r, 'paid'));
  return [...pending, ...paid].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
}

function getStatusBadge(statusKey) {
  switch (statusKey) {
    case 'belum_bayar':
      return { label: 'Belum Bayar', cls: 'dlv-badge dlv-badge--belum_bayar' };
    case 'diproses':
      return { label: 'Diproses', cls: 'dlv-badge dlv-badge--diproses' };
    case 'dikirim':
      return { label: 'Dikirim', cls: 'dlv-badge dlv-badge--dikirim' };
    case 'selesai':
      return { label: 'Selesai', cls: 'dlv-badge dlv-badge--selesai' };
    default:
      return { label: statusKey || '-', cls: 'dlv-badge' };
  }
}

function matchesSearch(entry, q) {
  if (!q) return true;
  const hay = [
    entry.noDokumen,
    entry.delivery?.noOrder,
    entry.delivery?.nama,
    entry.delivery?.telepon,
    entry.delivery?.alamat,
    entry.delivery?.kurir,
    entry.delivery?.resi,
    entry.delivery?.catatan
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

function summarizeItems(items) {
  if (!items.length) return '-';
  const shown = items.slice(0, 3).map(it => `${escapeHtml(it.nama)} x${escapeHtml(it.qty)}`);
  const rest = items.length - shown.length;
  return rest > 0 ? `${shown.join(', ')} (+${rest} item)` : shown.join(', ');
}

function countByStatus(entries) {
  return {
    semua: entries.length,
    belum_bayar: entries.filter(e => e.statusKey === 'belum_bayar').length,
    diproses: entries.filter(e => e.statusKey === 'diproses').length,
    dikirim: entries.filter(e => e.statusKey === 'dikirim').length,
    selesai: entries.filter(e => e.statusKey === 'selesai').length
  };
}

function renderCard(entry) {
  const badge = getStatusBadge(entry.statusKey);
  const dlv = entry.delivery || {};
  const isPending = entry.kind === 'pending';
  const hasWaPhone = Boolean(formatPhoneToWa(dlv.telepon));

  return `
    <div class="dlv-card" data-dlv-card="${escapeHtml(entry.id)}">
      <div class="dlv-card-main">
        <div class="dlv-card-head">
          <strong class="dlv-card-doc">${escapeHtml(entry.noDokumen)}</strong>
          ${!isPending && dlv.noOrder ? `<span class="dlv-card-ref">dari ${escapeHtml(dlv.noOrder)}</span>` : ''}
          <span class="dlv-card-time">
            ${escapeHtml(formatTanggalWaktu(entry.timestamp))}
            ${!isPending && entry.pembayaran.length ? ` &middot; Bayar: ${escapeHtml(entry.pembayaran.map(p => p.metode.toUpperCase()).join(', '))}` : ''}
          </span>
        </div>

        <div class="dlv-card-customer">
          <div class="dlv-card-name">${escapeHtml(dlv.nama || '-')}</div>
          <div class="dlv-card-meta">
            ${dlv.telepon ? `<span>Telp/WA: ${escapeHtml(dlv.telepon)}</span>` : ''}
            ${dlv.kurir ? `<span>Kurir: ${escapeHtml(dlv.kurir)}</span>` : ''}
            ${dlv.resi ? `<span>Resi: <span class="dlv-card-resi">${escapeHtml(dlv.resi)}</span></span>` : ''}
          </div>
          ${dlv.alamat ? `<div class="dlv-card-addr">${escapeHtml(dlv.alamat)}</div>` : ''}
          ${dlv.catatan ? `<div class="dlv-card-note">Catatan: ${escapeHtml(dlv.catatan)}</div>` : ''}
        </div>

        <div class="dlv-card-items">
          <strong>Item (${entry.items.length}):</strong> ${summarizeItems(entry.items)}
        </div>

        ${!isPending ? `
          <form class="dlv-card-status-form" data-dlv-status-form="${escapeHtml(entry.id)}">
            <select name="statusKirim" aria-label="Status kirim ${escapeHtml(entry.noDokumen)}">
              <option value="diproses" ${entry.statusKey === 'diproses' ? 'selected' : ''}>Diproses</option>
              <option value="dikirim" ${entry.statusKey === 'dikirim' ? 'selected' : ''}>Dikirim</option>
              <option value="selesai" ${entry.statusKey === 'selesai' ? 'selected' : ''}>Selesai</option>
            </select>
            <input type="text" name="resi" value="${escapeHtml(dlv.resi || '')}" placeholder="No. Resi (opsional)">
            <button type="submit" class="secondary">Simpan Status</button>
          </form>
        ` : ''}
      </div>

      <div class="dlv-card-aside">
        <span class="${escapeHtml(badge.cls)}">${escapeHtml(badge.label)}</span>
        <div class="dlv-card-total-wrap">
          <div class="dlv-card-total num">${formatRupiah(entry.totalTagihan)}</div>
          <div class="dlv-card-ongkir">
            ${entry.ongkir > 0 ? `Termasuk ongkir ${formatRupiah(entry.ongkir)}` : 'Ongkir Rp 0'}
          </div>
        </div>

        <div class="dlv-card-actions">
          ${isPending ? `
            <button type="button" class="primary" data-dlv-action="lunasi" data-id="${escapeHtml(entry.id)}">Lunasi</button>
            <button type="button" class="secondary" data-dlv-action="edit-order" data-id="${escapeHtml(entry.id)}">Edit Order</button>
            <button type="button" class="secondary" data-dlv-action="invoice-pending" data-id="${escapeHtml(entry.id)}">Invoice</button>
            <button type="button" class="secondary" data-dlv-action="label-pending" data-id="${escapeHtml(entry.id)}">Label 58mm</button>
            ${hasWaPhone ? `<button type="button" class="secondary" data-dlv-action="wa-pending" data-id="${escapeHtml(entry.id)}">Buka WA</button>` : ''}
            <button type="button" class="secondary dlv-btn-danger" data-dlv-action="batal" data-id="${escapeHtml(entry.id)}">Batal</button>
          ` : `
            <button type="button" class="secondary" data-dlv-action="invoice-paid" data-id="${escapeHtml(entry.id)}">Invoice</button>
            <button type="button" class="secondary" data-dlv-action="label-paid" data-id="${escapeHtml(entry.id)}">Label 58mm</button>
            ${hasWaPhone ? `<button type="button" class="secondary" data-dlv-action="wa-paid" data-id="${escapeHtml(entry.id)}">Buka WA</button>` : ''}
            <button type="button" class="secondary" data-dlv-action="cetak" data-id="${escapeHtml(entry.id)}">Cetak</button>
          `}
        </div>
      </div>
    </div>
  `;
}

function renderHeldCard(order) {
  const dlv = order?.deliveryForm || null;
  const hasDlv = Boolean(
    dlv && (String(dlv.nama || '').trim() || String(dlv.alamat || '').trim() || Number(order.ongkir || dlv.ongkir || 0) > 0)
  );
  const items = Array.isArray(order.items) ? order.items : [];
  const jam = order.tanggal ? formatJam(order.tanggal) : '-';

  return `
    <div data-hold-card="${escapeHtml(order.id)}" style="background:var(--surface); border:1px solid var(--border); border-radius:var(--radius); box-shadow:var(--shadow); padding:14px 16px; display:flex; flex-direction:column; gap:10px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap;">
        <div style="min-width:0;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-size:15px; color:var(--text);">${escapeHtml(order.label || `Parkir #${order.seq || 1}`)}</strong>
            <span style="display:inline-block; padding:2px 9px; border-radius:999px; font-size:11px; font-weight:700; background:var(--warn-soft); color:var(--warn-text); border:1px solid var(--warn-border);">
              Parkir / Hold
            </span>
            ${hasDlv ? `<span style="display:inline-block; padding:2px 9px; border-radius:999px; font-size:11px; font-weight:700; background:var(--accent-soft); color:var(--accent-text); border:1px solid var(--accent-border);">Delivery</span>` : ''}
          </div>
          <div style="font-size:12px; color:var(--text-mute); margin-top:3px;">
            Diparkir jam ${escapeHtml(jam)} &middot; ${Number(order.totalQty || 0)} item${order.kasir ? ` &middot; Kasir: ${escapeHtml(order.kasir)}` : ''}
          </div>
        </div>
        <div style="text-align:right; flex-shrink:0;">
          <div style="font-size:18px; font-weight:800; color:var(--accent-text);">${formatRupiah(order.totalNetto)}</div>
          <div style="font-size:11px; color:var(--text-mute);">
            ${Number(order.ongkir || 0) > 0 ? `Termasuk ongkir ${formatRupiah(order.ongkir)}` : (Number(order.diskonNota || 0) > 0 ? `Diskon ${formatRupiah(order.diskonNota)}` : 'Simpan sementara')}
          </div>
        </div>
      </div>

      <div style="padding:10px 12px; background:var(--surface-2); border:1px solid var(--border); border-radius:8px; font-size:13px; color:var(--text-soft);">
        ${hasDlv && dlv.alamat ? `<div style="margin-bottom:4px; font-size:12px;"><strong style="color:var(--text);">Alamat:</strong> ${escapeHtml(dlv.alamat)}</div>` : ''}
        <div style="font-size:12px;">
          <strong style="color:var(--text);">Item (${items.length}):</strong> ${summarizeItems(items)}
        </div>
      </div>

      <div style="display:flex; justify-content:flex-end; gap:8px; flex-wrap:wrap;">
        <button type="button" class="secondary" data-dlv-action="delete-hold" data-id="${escapeHtml(order.id)}" style="padding:8px 14px; font-size:13px; color:var(--danger); border-color:var(--danger-border);">
          Hapus
        </button>
        <button type="button" class="primary" data-dlv-action="resume-hold" data-id="${escapeHtml(order.id)}" style="padding:8px 16px; font-size:13px;">
          Lanjutkan ke Kasir
        </button>
      </div>
    </div>
  `;
}

function matchesHeldSearch(order, q) {
  if (!q) return true;
  const dlv = order?.deliveryForm || {};
  const itemNames = Array.isArray(order?.items) ? order.items.map(it => it.nama).join(' ') : '';
  const hay = [order?.label, dlv.nama, dlv.telepon, dlv.alamat, order?.kasir, itemNames]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

async function renderListBody() {
  const host = document.getElementById('dlv-list-body');
  const tabsHost = document.getElementById('dlv-filter-tabs');
  if (!host || !tabsHost) return;

  const allEntries = getAllEntries();
  let heldOrders = [];
  try {
    heldOrders = await listHeldOrders();
  } catch (err) {
    console.warn('Gagal memuat hold order di delivery-list:', err);
  }
  const counts = countByStatus(allEntries);

  const tabs = [
    { key: 'semua', label: 'Semua', count: counts.semua },
    { key: 'belum_bayar', label: 'Belum Bayar', count: counts.belum_bayar },
    { key: 'hold', label: 'Parkir / Hold', count: heldOrders.length },
    { key: 'diproses', label: 'Diproses', count: counts.diproses },
    { key: 'dikirim', label: 'Dikirim', count: counts.dikirim },
    { key: 'selesai', label: 'Selesai', count: counts.selesai }
  ];

  tabsHost.innerHTML = tabs.map(t => {
    const active = activeFilter === t.key;
    return `
      <button type="button" data-dlv-filter="${t.key}" style="padding:7px 12px; border-radius:8px; font-size:12px; font-weight:700; cursor:pointer; display:inline-flex; align-items:center; gap:6px; border:1px solid ${active ? 'var(--accent)' : 'var(--border)'}; background:${active ? 'var(--accent)' : 'var(--surface)'}; color:${active ? 'var(--accent-fg)' : 'var(--text-soft)'};">
        <span>${t.label}</span>
        <span style="padding:1px 6px; border-radius:999px; font-size:11px; background:${active ? 'rgba(255,255,255,0.22)' : 'var(--surface-2)'}; color:${active ? 'var(--accent-fg)' : 'var(--text-soft)'};">${t.count}</span>
      </button>
    `;
  }).join('');

  const q = searchQuery.trim().toLowerCase();

  if (activeFilter === 'hold') {
    const filteredHold = heldOrders.filter(o => matchesHeldSearch(o, q));
    if (filteredHold.length === 0) {
      host.innerHTML = `
        <div style="text-align:center; padding:3rem 1rem; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius); color:var(--text-mute); font-size:14px;">
          ${q ? `Tidak ada pesanan diparkir untuk pencarian "${escapeHtml(searchQuery)}".` : 'Belum ada pesanan yang diparkir. Klik tombol + di Kasir saat ada item di keranjang untuk menyimpan sementara.'}
        </div>
      `;
      return;
    }
    host.innerHTML = `<div style="display:flex; flex-direction:column; gap:10px;">${filteredHold.map(renderHeldCard).join('')}</div>`;
    return;
  }

  const filtered = allEntries.filter(entry => {
    if (activeFilter !== 'semua' && entry.statusKey !== activeFilter) return false;
    return matchesSearch(entry, q);
  });

  if (filtered.length === 0) {
    host.innerHTML = `
      <div style="text-align:center; padding:3rem 1rem; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius); color:var(--text-mute); font-size:14px;">
        Tidak ada delivery order${q ? ` untuk pencarian "${escapeHtml(searchQuery)}"` : ''}.
      </div>
    `;
    return;
  }

  host.innerHTML = `<div style="display:flex; flex-direction:column; gap:10px;">${filtered.map(renderCard).join('')}</div>`;
}

function renderFeedback() {
  const el = document.getElementById('dlv-feedback');
  if (!el) return;
  if (!inlineFeedback) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.style.display = 'block';
  el.textContent = inlineFeedback.text;
  if (inlineFeedback.type === 'ok') {
    el.style.background = 'var(--ok-soft)';
    el.style.borderColor = '#6ee7b7';
    el.style.color = '#047857';
  } else {
    el.style.background = 'var(--danger-soft)';
    el.style.borderColor = '#fca5a5';
    el.style.color = 'var(--danger)';
  }
}

async function loadTokoCached() {
  try {
    const tokoMeta = await getByKey('meta', 'toko');
    if (tokoMeta?.value) {
      cachedToko = { nama: 'Toko Saya', alamat: '', telp: '', rekening: '', ...tokoMeta.value };
    }
  } catch (err) {
    console.warn('Gagal memuat profil toko:', err);
  }
  return cachedToko;
}

async function refreshData() {
  const [data] = await Promise.all([
    listDeliverySemua({ includeBatal: false }),
    loadTokoCached()
  ]);
  cachedData = data;
  renderFeedback();
  await renderListBody();
}

async function openPelunasanModal(order) {
  document.getElementById(DLV_MODAL_ID)?.remove();

  const METHOD_LABELS = {
    tunai: 'Tunai',
    qris: 'QRIS',
    transfer: 'Transfer',
    kartu: 'Kartu'
  };
  let savedMethods = null;
  try {
    savedMethods = (await getByKey('meta', 'metodeBayarAktif'))?.value;
  } catch {
    savedMethods = null;
  }
  const rawActive = Array.isArray(savedMethods) && savedMethods.length > 0 ? savedMethods : ['tunai', 'qris'];
  const activeMethods = rawActive.includes('tunai') ? rawActive : ['tunai', ...rawActive];
  const orderedMethods = ['transfer', 'qris', 'kartu', 'tunai'].filter(m => activeMethods.includes(m));
  if (orderedMethods.length === 0) orderedMethods.push('tunai');

  const totalTagihan = hitungTotalOrder(order);
  let selectedMetode = orderedMethods[0];
  const gridCols = Math.min(orderedMethods.length, 4);

  const overlay = document.createElement('div');
  overlay.id = DLV_MODAL_ID;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.style.cssText = 'position:fixed; inset:0; z-index:990; background:rgba(15,23,42,0.55); display:flex; align-items:center; justify-content:center; padding:16px;';

  overlay.innerHTML = `
    <div style="background:var(--surface); border:1px solid var(--border); border-radius:12px; box-shadow:var(--shadow-lg); width:100%; max-width:440px; overflow:hidden;">
      <div style="display:flex; justify-content:space-between; align-items:center; padding:14px 18px; border-bottom:1px solid var(--border);">
        <div>
          <div style="font-size:16px; font-weight:700; color:var(--text);">Lunasi ${escapeHtml(order.noOrder || order.id)}</div>
          <div style="font-size:12px; color:var(--text-mute); margin-top:2px;">${escapeHtml(order.delivery?.nama || '-')}</div>
        </div>
        <button type="button" data-modal-close aria-label="Tutup" style="width:32px; height:32px; border:1px solid var(--border); background:var(--surface-2); color:var(--text-soft); border-radius:8px; cursor:pointer; font-size:18px;">&times;</button>
      </div>
      <div style="padding:16px 18px; display:flex; flex-direction:column; gap:12px;">
        <div style="padding:12px 14px; background:var(--surface-2); border:1px solid var(--border); border-radius:8px; display:flex; justify-content:space-between; align-items:baseline;">
          <span style="font-size:13px; color:var(--text-soft); font-weight:600;">Total Tagihan</span>
          <span style="font-size:22px; font-weight:800; color:var(--accent);">${formatRupiah(totalTagihan)}</span>
        </div>

        <div>
          <label style="margin-bottom:6px;">Metode Pembayaran</label>
          <div style="display:grid; grid-template-columns:repeat(${gridCols}, 1fr); gap:8px;">
            ${orderedMethods.map(m => {
              const isActive = m === selectedMetode;
              return `<button type="button" data-pay-method="${m}" style="padding:10px 8px; border-radius:8px; font-size:13px; font-weight:700; cursor:pointer; border:1.5px solid ${isActive ? 'var(--accent)' : 'var(--border)'}; background:${isActive ? 'var(--accent)' : 'var(--surface)'}; color:${isActive ? '#fff' : 'var(--text-soft)'};">${escapeHtml(METHOD_LABELS[m] || m)}</button>`;
            }).join('')}
          </div>
        </div>

        <div id="dlv-tunai-wrap" style="display:${selectedMetode === 'tunai' ? 'flex' : 'none'}; flex-direction:column; gap:8px;">
          <div>
            <label for="dlv-input-nominal">Nominal Tunai Diterima</label>
            <input type="text" inputmode="numeric" id="dlv-input-nominal" value="${totalTagihan.toLocaleString('id-ID')}" style="width:100%; text-align:right; font-size:18px; font-weight:700; border:2px solid var(--ok);">
          </div>
          <div id="dlv-kembalian-box" style="padding:8px 12px; border-radius:8px; background:var(--ok-soft); color:#047857; font-size:13px; font-weight:700; display:none;">
            Kembalian: <span id="dlv-kembalian-val">Rp 0</span>
          </div>
        </div>

        <div id="dlv-pay-error" style="display:none; padding:8px 12px; border-radius:8px; background:var(--danger-soft); border:1px solid #fca5a5; color:var(--danger); font-size:12px; font-weight:600;"></div>

        <div style="display:flex; gap:8px; margin-top:4px;">
          <button type="button" class="secondary" data-modal-close style="flex:1; padding:11px;">Batal</button>
          <button type="button" class="primary" id="dlv-btn-confirm-pay" style="flex:1.4; padding:11px;">Konfirmasi Lunas</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const tunaiWrap = overlay.querySelector('#dlv-tunai-wrap');
  const inputNominal = overlay.querySelector('#dlv-input-nominal');
  const kembalianBox = overlay.querySelector('#dlv-kembalian-box');
  const kembalianVal = overlay.querySelector('#dlv-kembalian-val');
  const errEl = overlay.querySelector('#dlv-pay-error');
  const btnConfirm = overlay.querySelector('#dlv-btn-confirm-pay');

  bindNumericInput(inputNominal);

  const closeModal = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  const showErr = (msg) => {
    errEl.textContent = msg;
    errEl.style.display = 'block';
  };

  const updateKembalian = () => {
    if (selectedMetode !== 'tunai') {
      kembalianBox.style.display = 'none';
      return;
    }
    const nominal = readNumericInput(inputNominal);
    if (!Number.isSafeInteger(nominal)) {
      kembalianBox.style.display = 'none';
      return;
    }
    const k = hitungKembalianTunai([{ metode: 'tunai', jumlah: nominal }], totalTagihan);
    if (k > 0) {
      kembalianBox.style.display = 'block';
      kembalianVal.textContent = formatRupiah(k);
    } else {
      kembalianBox.style.display = 'none';
    }
  };

  inputNominal.addEventListener('input', updateKembalian);

  overlay.querySelectorAll('[data-pay-method]').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedMetode = btn.dataset.payMethod;
      overlay.querySelectorAll('[data-pay-method]').forEach(b => {
        const active = b.dataset.payMethod === selectedMetode;
        b.style.borderColor = active ? 'var(--accent)' : 'var(--border)';
        b.style.background = active ? 'var(--accent)' : 'var(--surface)';
        b.style.color = active ? '#fff' : 'var(--text-soft)';
      });
      tunaiWrap.style.display = selectedMetode === 'tunai' ? 'flex' : 'none';
      errEl.style.display = 'none';
      updateKembalian();
      if (selectedMetode === 'tunai') {
        inputNominal.focus();
        inputNominal.select();
      }
    });
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-modal-close]')) {
      closeModal();
    }
  });

  btnConfirm.addEventListener('click', async () => {
    errEl.style.display = 'none';

    const shiftAktif = await getShiftTerbuka();
    if (!shiftAktif) {
      showErr('Tidak ada shift terbuka. Buka shift dulu di tab Shift sebelum melunasi.');
      return;
    }

    const jumlah = selectedMetode === 'tunai' ? readNumericInput(inputNominal) : totalTagihan;
    const pembayaran = [{ metode: selectedMetode, jumlah }];
    const v = validateCheckout(order.items || [], pembayaran, totalTagihan);
    if (!v.ok) {
      if (v.reason === 'kurang-bayar') showErr(`Nominal kurang ${formatRupiah(v.kurang)}.`);
      else showErr('Nominal pembayaran belum valid.');
      return;
    }

    btnConfirm.disabled = true;
    try {
      const result = await lunasiPendingDelivery(order.id, {
        shiftId: shiftAktif.id,
        pembayaran,
        kasir: shiftAktif.kasir
      });
      const sale = result?.sale || result;
      inlineFeedback = {
        type: 'ok',
        text: `Order ${order.noOrder || order.id} berhasil dilunasi (${sale?.noStruk || 'TRX'}).`
      };
      closeModal();
      await refreshData();
      if (sale) {
        await showInvoiceModal(sale, { onCetakStruk: () => cetakStruk(sale) });
      }
    } catch (err) {
      showErr('Gagal melunasi: ' + err.message);
      btnConfirm.disabled = false;
    }
  });
}

function openBatalModal(order) {
  document.getElementById(DLV_MODAL_ID)?.remove();

  const overlay = document.createElement('div');
  overlay.id = DLV_MODAL_ID;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.style.cssText = 'position:fixed; inset:0; z-index:990; background:rgba(15,23,42,0.55); display:flex; align-items:center; justify-content:center; padding:16px;';

  overlay.innerHTML = `
    <div style="background:var(--surface); border:1px solid var(--border); border-radius:12px; box-shadow:var(--shadow-lg); width:100%; max-width:420px; overflow:hidden;">
      <div style="display:flex; justify-content:space-between; align-items:center; padding:14px 18px; border-bottom:1px solid var(--border);">
        <div style="font-size:16px; font-weight:700; color:var(--text);">Batalkan ${escapeHtml(order.noOrder || order.id)}</div>
        <button type="button" data-modal-close aria-label="Tutup" style="width:32px; height:32px; border:1px solid var(--border); background:var(--surface-2); color:var(--text-soft); border-radius:8px; cursor:pointer; font-size:18px;">&times;</button>
      </div>
      <form id="dlv-batal-form" style="padding:16px 18px; display:flex; flex-direction:column; gap:12px;">
        <p style="font-size:13px; color:var(--text-soft); line-height:1.45;">
          Order pending untuk <strong style="color:var(--text);">${escapeHtml(order.delivery?.nama || '-')}</strong> akan ditandai batal dan tidak lagi tampil di daftar aktif.
        </p>
        <div>
          <label for="dlv-batal-alasan">Alasan Pembatalan</label>
          <input type="text" id="dlv-batal-alasan" value="Dibatalkan pelanggan" required style="width:100%;">
        </div>
        <div id="dlv-batal-error" style="display:none; padding:8px 12px; border-radius:8px; background:var(--danger-soft); border:1px solid #fca5a5; color:var(--danger); font-size:12px; font-weight:600;"></div>
        <div style="display:flex; gap:8px; margin-top:4px;">
          <button type="button" class="secondary" data-modal-close style="flex:1; padding:10px;">Kembali</button>
          <button type="submit" style="flex:1.2; padding:10px; border:none; border-radius:8px; background:var(--danger); color:#fff; font-weight:700; font-size:14px; cursor:pointer;">Batalkan Order</button>
        </div>
      </form>
    </div>
  `;

  document.body.appendChild(overlay);

  const closeModal = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-modal-close]')) closeModal();
  });

  const form = overlay.querySelector('#dlv-batal-form');
  const errEl = overlay.querySelector('#dlv-batal-error');
  const alasanInput = overlay.querySelector('#dlv-batal-alasan');
  alasanInput.focus();
  alasanInput.select();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const alasan = alasanInput.value.trim();
    if (!alasan) {
      errEl.textContent = 'Isi alasan pembatalan.';
      errEl.style.display = 'block';
      return;
    }
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      await batalkanPendingDelivery(order.id, alasan);
      inlineFeedback = { type: 'ok', text: `Order ${order.noOrder || order.id} dibatalkan.` };
      closeModal();
      await refreshData();
    } catch (err) {
      errEl.textContent = 'Gagal membatalkan: ' + err.message;
      errEl.style.display = 'block';
      submitBtn.disabled = false;
    }
  });
}

export async function showDeliveryList() {
  inlineFeedback = null;
  const container = document.querySelector('[data-panel="kasir"]');
  if (!container) return;

  container.innerHTML = `
    <div id="delivery-list-root" style="height:calc(100vh - 110px); display:flex; flex-direction:column; gap:10px; overflow:hidden;">
      <div style="background:var(--surface); border:1px solid var(--border); border-radius:var(--radius); box-shadow:var(--shadow); padding:12px 16px; display:flex; flex-direction:column; gap:10px; flex-shrink:0;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
            <button type="button" class="secondary" data-action-global="back-kasir" style="padding:8px 14px; font-size:13px;">&larr; Kembali ke Kasir</button>
            <h2 style="margin:0; font-size:18px; color:var(--text);">Delivery Order</h2>
            <button type="button" class="secondary" id="dlv-btn-import-pelanggan" style="padding:7px 12px; font-size:12px;">
              Import Pelanggan
            </button>
          </div>
          <input
            type="search"
            id="dlv-search-input"
            value="${escapeHtml(searchQuery)}"
            placeholder="Cari nama, HP, alamat, no. dokumen, atau resi..."
            style="width:100%; max-width:340px; padding:9px 12px; font-size:13px;">
        </div>
        <div id="dlv-filter-tabs" style="display:flex; gap:6px; flex-wrap:wrap;"></div>
        <div id="dlv-feedback" style="display:none; padding:8px 12px; border:1px solid var(--border); border-radius:8px; font-size:12px; font-weight:600;"></div>
      </div>

      <div id="dlv-list-body" style="flex:1; overflow-y:auto; min-height:0; padding-right:2px;">
        <div style="text-align:center; padding:2rem; color:var(--text-mute);">Memuat daftar delivery...</div>
      </div>
    </div>
  `;

  const root = container.querySelector('#delivery-list-root');
  const searchInput = root.querySelector('#dlv-search-input');
  const btnImportPelanggan = root.querySelector('#dlv-btn-import-pelanggan');

  btnImportPelanggan.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.csv,.txt,application/json,text/csv';
    input.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      btnImportPelanggan.disabled = true;
      try {
        const text = await file.text();
        const { valid, errors } = parseImportPelanggan(text, file.name);
        if (valid.length === 0) {
          const detail = errors[0]?.reason ? ` (${errors[0].reason})` : '';
          inlineFeedback = { type: 'error', text: `Tidak ada data pelanggan valid untuk diimport${detail}.` };
          renderFeedback();
          return;
        }
        const res = await importPelangganBulk(valid);
        const errInfo = errors.length > 0 ? `, ${errors.length} baris error` : '';
        inlineFeedback = {
          type: 'ok',
          text: `Import pelanggan selesai: ${res.baru} baru, ${res.diperbarui} diperbarui, ${res.dilewati} dilewati${errInfo}.`
        };
        await refreshData();
      } catch (err) {
        inlineFeedback = { type: 'error', text: 'Gagal import pelanggan: ' + err.message };
        renderFeedback();
      } finally {
        btnImportPelanggan.disabled = false;
      }
    };
    input.click();
  });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    renderListBody();
  });

  root.addEventListener('click', async (e) => {
    const filterBtn = e.target.closest('[data-dlv-filter]');
    if (filterBtn) {
      activeFilter = filterBtn.dataset.dlvFilter;
      await renderListBody();
      return;
    }

    const actionBtn = e.target.closest('[data-dlv-action]');
    if (!actionBtn) return;

    const action = actionBtn.dataset.dlvAction;
    const id = actionBtn.dataset.id;

    try {
      if (action === 'resume-hold') {
        if (typeof window.resumeHeldOrder !== 'function') {
          inlineFeedback = { type: 'error', text: 'Fungsi lanjutkan pesanan tidak tersedia.' };
          renderFeedback();
          return;
        }
        await window.resumeHeldOrder(id);
      } else if (action === 'delete-hold') {
        await deleteHeldOrder(id);
        inlineFeedback = { type: 'ok', text: 'Pesanan yang diparkir dihapus.' };
        renderFeedback();
        await renderListBody();
      } else if (action === 'edit-order') {
        if (typeof window.editPendingDeliveryOrder !== 'function') {
          inlineFeedback = { type: 'error', text: 'Fungsi edit order tidak tersedia.' };
          renderFeedback();
          return;
        }
        await window.editPendingDeliveryOrder(id);
      } else if (action === 'label-pending') {
        const order = (await getPendingDelivery(id)) || cachedData.pending.find(o => o.id === id);
        if (!order) {
          inlineFeedback = { type: 'error', text: 'Order tidak ditemukan.' };
          renderFeedback();
          return;
        }
        await cetakLabelPengiriman(order);
        inlineFeedback = { type: 'ok', text: `Label pengiriman 58mm untuk ${order.noOrder || order.id} dikirim.` };
        renderFeedback();
      } else if (action === 'wa-pending') {
        const order = (await getPendingDelivery(id)) || cachedData.pending.find(o => o.id === id);
        if (!order) {
          inlineFeedback = { type: 'error', text: 'Order tidak ditemukan.' };
          renderFeedback();
          return;
        }
        const phone = order.delivery?.telepon;
        if (!formatPhoneToWa(phone)) {
          inlineFeedback = { type: 'error', text: 'Nomor telepon/WA pelanggan tidak valid.' };
          renderFeedback();
          return;
        }
        const url = buildWaUrl(phone, buildWaOrderMessage(order, cachedToko));
        await openExternalUrl(url);
        inlineFeedback = { type: 'ok', text: `Membuka WhatsApp untuk ${order.delivery?.nama || order.noOrder || 'pelanggan'}.` };
        renderFeedback();
      } else if (action === 'invoice-pending') {
        const order = (await getPendingDelivery(id)) || cachedData.pending.find(o => o.id === id);
        if (!order) {
          inlineFeedback = { type: 'error', text: 'Order tidak ditemukan.' };
          renderFeedback();
          return;
        }
        await showInvoiceModal(order);
      } else if (action === 'lunasi') {
        const order = (await getPendingDelivery(id)) || cachedData.pending.find(o => o.id === id);
        if (!order) {
          inlineFeedback = { type: 'error', text: 'Order tidak ditemukan.' };
          renderFeedback();
          return;
        }
        await openPelunasanModal(order);
      } else if (action === 'batal') {
        const order = (await getPendingDelivery(id)) || cachedData.pending.find(o => o.id === id);
        if (!order) {
          inlineFeedback = { type: 'error', text: 'Order tidak ditemukan.' };
          renderFeedback();
          return;
        }
        openBatalModal(order);
      } else if (action === 'invoice-paid') {
        const sale = (await getPenjualan(id)) || cachedData.paid.find(s => s.id === id);
        if (!sale) {
          inlineFeedback = { type: 'error', text: 'Transaksi tidak ditemukan.' };
          renderFeedback();
          return;
        }
        await showInvoiceModal(sale, { onCetakStruk: () => cetakStruk(sale) });
      } else if (action === 'label-paid') {
        const sale = (await getPenjualan(id)) || cachedData.paid.find(s => s.id === id);
        if (!sale) {
          inlineFeedback = { type: 'error', text: 'Transaksi tidak ditemukan.' };
          renderFeedback();
          return;
        }
        await cetakLabelPengiriman(sale);
        inlineFeedback = { type: 'ok', text: `Label pengiriman 58mm untuk ${sale.noStruk || sale.id} dikirim.` };
        renderFeedback();
      } else if (action === 'wa-paid') {
        const sale = (await getPenjualan(id)) || cachedData.paid.find(s => s.id === id);
        if (!sale) {
          inlineFeedback = { type: 'error', text: 'Transaksi tidak ditemukan.' };
          renderFeedback();
          return;
        }
        const phone = sale.delivery?.telepon;
        if (!formatPhoneToWa(phone)) {
          inlineFeedback = { type: 'error', text: 'Nomor telepon/WA pelanggan tidak valid.' };
          renderFeedback();
          return;
        }
        const url = buildWaUrl(phone, buildWaOrderMessage(sale, cachedToko));
        await openExternalUrl(url);
        inlineFeedback = { type: 'ok', text: `Membuka WhatsApp untuk ${sale.delivery?.nama || sale.noStruk || 'pelanggan'}.` };
        renderFeedback();
      } else if (action === 'cetak') {
        const sale = (await getPenjualan(id)) || cachedData.paid.find(s => s.id === id);
        if (!sale) {
          inlineFeedback = { type: 'error', text: 'Transaksi tidak ditemukan.' };
          renderFeedback();
          return;
        }
        await cetakStruk(sale);
      }
    } catch (err) {
      inlineFeedback = { type: 'error', text: err.message };
      renderFeedback();
    }
  });

  root.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-dlv-status-form]');
    if (!form) return;
    e.preventDefault();

    const saleId = form.dataset.dlvStatusForm;
    const statusKirim = form.statusKirim.value;
    const resi = form.resi.value.trim();
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      await updateStatusDelivery(saleId, { statusKirim, resi });
      inlineFeedback = { type: 'ok', text: `Status pengiriman diperbarui menjadi "${statusKirim}".` };
      await refreshData();
    } catch (err) {
      inlineFeedback = { type: 'error', text: 'Gagal memperbarui status: ' + err.message };
      renderFeedback();
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  try {
    await refreshData();
  } catch (err) {
    inlineFeedback = { type: 'error', text: 'Gagal memuat daftar delivery: ' + err.message };
    renderFeedback();
    const body = document.getElementById('dlv-list-body');
    if (body) body.innerHTML = '';
  }
}

window.showDeliveryList = showDeliveryList;
