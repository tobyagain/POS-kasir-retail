// Modal Daftar Pesanan Diparkir (Hold / Simpan Sementara)
import { listHeldOrders, deleteHeldOrder } from '../services/holdOrderService.js';
import { escapeHtml, formatRupiah, formatJam } from './utils.js';

const MODAL_ID = 'hold-orders-modal';

function hasDeliveryInfo(order) {
  const dlv = order?.deliveryForm;
  if (!dlv) return false;
  return Boolean(
    String(dlv.nama || '').trim() ||
    String(dlv.alamat || '').trim() ||
    Number(order?.ongkir || dlv.ongkir || 0) > 0
  );
}

function formatItemsSummary(items) {
  if (!Array.isArray(items) || items.length === 0) return '-';
  const preview = items.slice(0, 4).map(it => `${it.qty}x ${it.nama}`);
  const rest = items.length - preview.length;
  return rest > 0 ? `${preview.join(', ')} (+${rest} item)` : preview.join(', ');
}

export function openHoldOrdersModal({ onResume, onChanged } = {}) {
  document.getElementById(MODAL_ID)?.remove();

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.className = 'pos-modal-backdrop';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'hom-title');

  overlay.innerHTML = `
    <div class="pos-modal pos-modal--hold" data-modal-card>
      <div class="pos-modal-head">
        <div>
          <h2 id="hom-title" class="pos-modal-title">Pesanan Diparkir</h2>
          <div id="hom-subtitle" class="pos-modal-subtitle">Pilih pesanan untuk dilanjutkan ke keranjang Kasir.</div>
        </div>
        <button type="button" class="pos-modal-close" data-hom-close aria-label="Tutup">&times;</button>
      </div>
      <div class="pos-modal-body hom-body">
        <div id="hom-list" class="hom-list"></div>
      </div>
      <div class="pos-modal-foot">
        <div class="pos-modal-foot-left">
          <span id="hom-count-label" class="hom-count-label">0 pesanan</span>
        </div>
        <div class="pos-modal-foot-right">
          <button type="button" class="secondary" data-hom-close>Tutup <span class="shortcut-hint">Esc</span></button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const listEl = overlay.querySelector('#hom-list');
  const countEl = overlay.querySelector('#hom-count-label');

  const close = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
  };

  const render = async () => {
    let orders = [];
    try {
      orders = await listHeldOrders();
    } catch (err) {
      listEl.innerHTML = `<div class="hom-empty"><p>Gagal memuat pesanan diparkir: ${escapeHtml(err?.message || 'error')}</p></div>`;
      if (countEl) countEl.textContent = '0 pesanan diparkir';
      return;
    }
    if (countEl) {
      countEl.textContent = `${orders.length} pesanan diparkir`;
    }

    if (orders.length === 0) {
      listEl.innerHTML = `
        <div class="hom-empty">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2"></rect>
            <path d="M8 10h8"></path>
            <path d="M8 14h5"></path>
          </svg>
          <p>Belum ada pesanan yang diparkir. Klik tombol <strong>+</strong> saat ada item di keranjang untuk menyimpan sementara.</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = orders.map(order => {
      const isDelivery = hasDeliveryInfo(order);
      const jam = order.tanggal ? formatJam(order.tanggal) : '-';
      const totalQty = Number(order.totalQty || 0);
      const totalTagihan = Number(order.totalNetto || 0);
      const metaNotes = [];
      if (Number(order.diskonNota || 0) > 0) {
        metaNotes.push(`Diskon ${formatRupiah(order.diskonNota)}`);
      }
      if (Number(order.ongkir || 0) > 0) {
        metaNotes.push(`Ongkir ${formatRupiah(order.ongkir)}`);
      }

      return `
        <div class="hom-card" data-hom-card="${escapeHtml(order.id)}">
          <div class="hom-card-top">
            <div class="hom-card-title-wrap">
              <strong class="hom-card-label">${escapeHtml(order.label || `Parkir #${order.seq || 1}`)}</strong>
              ${isDelivery ? `
                <span class="hom-badge-dlv">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="1" y="3" width="15" height="13"></rect>
                    <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon>
                    <circle cx="5.5" cy="18.5" r="2.5"></circle>
                    <circle cx="18.5" cy="18.5" r="2.5"></circle>
                  </svg>
                  Delivery
                </span>
              ` : ''}
              <span class="hom-card-time">${escapeHtml(jam)} &middot; ${totalQty} item</span>
            </div>
            <div class="hom-card-total num">${formatRupiah(totalTagihan)}</div>
          </div>

          <div class="hom-card-items">${escapeHtml(formatItemsSummary(order.items))}</div>

          ${metaNotes.length > 0 ? `<div class="hom-card-meta">${escapeHtml(metaNotes.join(' · '))}</div>` : ''}

          <div class="hom-card-actions">
            <button type="button" class="hom-btn-delete" data-hom-action="delete" data-id="${escapeHtml(order.id)}">Hapus</button>
            <button type="button" class="primary hom-btn-resume" data-hom-action="resume" data-id="${escapeHtml(order.id)}">Lanjutkan</button>
          </div>
        </div>
      `;
    }).join('');
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  overlay.addEventListener('click', async (e) => {
    if (e.target === overlay || e.target.closest('[data-hom-close]')) {
      close();
      return;
    }

    const btn = e.target.closest('[data-hom-action]');
    if (!btn) return;
    const action = btn.dataset.homAction;
    const id = btn.dataset.id;

    if (action === 'delete') {
      try {
        await deleteHeldOrder(id);
        await render();
        if (typeof onChanged === 'function') onChanged();
      } catch (err) {
        console.warn('Gagal hapus pesanan parkir:', err);
      }
      return;
    }

    if (action === 'resume') {
      try {
        const orders = await listHeldOrders();
        const order = orders.find(o => o.id === id);
        close();
        if (order && typeof onResume === 'function') {
          onResume(order);
        }
      } catch (err) {
        console.warn('Gagal memuat pesanan parkir:', err);
      }
    }
  });

  render().then(() => {
    const firstResume = overlay.querySelector('[data-hom-action="resume"]');
    if (firstResume) firstResume.focus();
  });
}
