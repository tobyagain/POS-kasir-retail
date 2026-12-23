// UI Modal Preview & Export Screenshot Invoice PNG
import { getByKey } from '../data/db.js';
import {
  buildInvoiceData,
  renderInvoiceCanvas,
  copyInvoiceImageToClipboard,
  downloadInvoiceImage
} from '../print/renderInvoiceImage.js';
import { buildWaOrderMessage, buildWaUrl, formatPhoneToWa } from '../core/whatsapp.js';
import { cetakLabelPengiriman } from '../services/printService.js';
import { openExternalUrl } from '../services/desktopBridge.js';

const MODAL_ID = 'invoice-modal-overlay';

function preloadLogoImage(dataUrl, timeoutMs = 600) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (img) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const img = new Image();
    img.onload = () => finish(img.width > 0 && img.height > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = dataUrl;
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFilename(name) {
  return String(name || 'draft').replace(/[^a-zA-Z0-9_-]/g, '-');
}

function setStatus(el, message, type = 'info') {
  if (!el) return;
  if (!message) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.style.display = 'block';
  el.textContent = message;
  if (type === 'ok') {
    el.style.background = 'var(--ok-soft)';
    el.style.borderColor = '#6ee7b7';
    el.style.color = '#047857';
  } else if (type === 'error') {
    el.style.background = 'var(--danger-soft)';
    el.style.borderColor = '#fca5a5';
    el.style.color = 'var(--danger)';
  } else {
    el.style.background = 'var(--surface-2)';
    el.style.borderColor = 'var(--border)';
    el.style.color = 'var(--text-soft)';
  }
}

export async function showInvoiceModal(record, { onCetakStruk } = {}) {
  // Pastikan hanya satu modal terbuka
  document.getElementById(MODAL_ID)?.remove();

  let tokoValue = { nama: 'Toko Saya', alamat: '', telp: '', rekening: '' };
  try {
    const tokoMeta = await getByKey('meta', 'toko');
    if (tokoMeta?.value) {
      tokoValue = { ...tokoValue, ...tokoMeta.value };
    }
  } catch (err) {
    console.warn('Gagal memuat profil toko:', err);
  }

  let logoImage = null;
  try {
    const logoMeta = await getByKey('meta', 'tokoLogo');
    const logoVal = logoMeta?.value;
    if (typeof logoVal === 'string' && /^data:image\/(png|jpe?g|webp);base64,/i.test(logoVal)) {
      logoImage = await preloadLogoImage(logoVal, 600);
    }
  } catch (err) {
    console.warn('Gagal memuat logo toko:', err);
  }

  const data = buildInvoiceData(record, tokoValue);
  const canvas = renderInvoiceCanvas(data, { logoImage });
  const noDokumen = data.noDokumen || record?.noStruk || record?.noOrder || 'DRAFT';
  const filename = `invoice-${sanitizeFilename(noDokumen)}.png`;
  const hasDeliveryInfo = Boolean(data.delivery.nama || data.delivery.alamat);
  const showRekeningTip = data.statusBayar !== 'lunas' && !String(tokoValue.rekening || '').trim();

  canvas.style.maxWidth = '100%';
  canvas.style.height = 'auto';
  canvas.style.display = 'block';
  canvas.style.margin = '0 auto';
  canvas.style.border = '1px solid var(--border)';
  canvas.style.borderRadius = '8px';
  canvas.style.background = '#fff';

  const overlay = document.createElement('div');
  overlay.id = MODAL_ID;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `Invoice ${noDokumen}`);
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:1000',
    'background:rgba(15,23,42,0.55)',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'padding:16px'
  ].join(';');

  overlay.innerHTML = `
    <div data-modal-card style="background:var(--surface); border:1px solid var(--border); border-radius:12px; box-shadow:var(--shadow-lg); width:100%; max-width:560px; max-height:92vh; display:flex; flex-direction:column; overflow:hidden;">
      <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:14px 18px; border-bottom:1px solid var(--border); background:var(--surface);">
        <div style="min-width:0;">
          <div style="font-size:16px; font-weight:700; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
            Invoice ${escapeHtml(noDokumen)}
          </div>
          <div style="font-size:12px; color:var(--text-mute); margin-top:2px;">
            Salin gambar untuk dikirim ke WhatsApp atau unduh sebagai PNG
          </div>
        </div>
        <button type="button" data-invoice-close aria-label="Tutup" style="width:34px; height:34px; border:1px solid var(--border); background:var(--surface-2); color:var(--text-soft); border-radius:8px; cursor:pointer; font-size:20px; line-height:1; font-weight:600; flex-shrink:0;">
          &times;
        </button>
      </div>

      <div style="flex:1; overflow-y:auto; padding:16px; background:var(--canvas);">
        <div data-invoice-canvas-host></div>
      </div>

      <div style="padding:12px 18px; border-top:1px solid var(--border); background:var(--surface);">
        <div id="invoice-modal-status" style="display:none; margin-bottom:10px; padding:8px 12px; border:1px solid var(--border); border-radius:8px; font-size:12px; font-weight:600;"></div>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
          <button type="button" class="primary" data-invoice-action="copy" style="flex:1 1 200px; padding:10px 14px; font-size:13px;">
            Salin Gambar (Ctrl+V ke WA)
          </button>
          <button type="button" class="secondary" data-invoice-action="copy-wa-text" style="flex:1 1 130px; padding:10px 12px; font-size:13px;">
            Salin Teks WA
          </button>
          <button type="button" class="secondary" data-invoice-action="open-wa" style="flex:1 1 110px; padding:10px 12px; font-size:13px;">
            Buka WA
          </button>
          <button type="button" class="secondary" data-invoice-action="download" style="flex:1 1 125px; padding:10px 12px; font-size:13px;">
            Download PNG
          </button>
          ${hasDeliveryInfo ? `
            <button type="button" class="secondary" data-invoice-action="print-label" style="flex:1 1 115px; padding:10px 12px; font-size:13px;">
              Label 58mm
            </button>
          ` : ''}
          ${typeof onCetakStruk === 'function' ? `
            <button type="button" class="secondary" data-invoice-action="print" style="flex:1 1 110px; padding:10px 12px; font-size:13px;">
              Cetak Struk
            </button>
          ` : ''}
        </div>
        ${showRekeningTip ? `
          <div style="margin-top:8px; font-size:11px; color:var(--text-mute); line-height:1.35;">
            Tip: isi Info Rekening di Pengaturan agar tampil otomatis di invoice.
          </div>
        ` : ''}
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector('[data-invoice-canvas-host]').appendChild(canvas);

  const statusEl = overlay.querySelector('#invoice-modal-status');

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
    if (e.target === overlay || e.target.closest('[data-invoice-close]')) {
      closeModal();
    }
  });

  const btnCopy = overlay.querySelector('[data-invoice-action="copy"]');
  if (btnCopy) {
    btnCopy.addEventListener('click', async () => {
      btnCopy.disabled = true;
      setStatus(statusEl, 'Menyalin gambar ke clipboard...', 'info');
      try {
        const res = await copyInvoiceImageToClipboard(canvas);
        if (res?.ok) {
          setStatus(statusEl, 'Tersalin ke clipboard — tinggal Ctrl+V di WhatsApp', 'ok');
        } else {
          const detail = res?.message ? ` (${res.message})` : '';
          setStatus(
            statusEl,
            `Gagal menyalin ke clipboard${detail}. Gunakan tombol Download PNG sebagai alternatif.`,
            'error'
          );
        }
      } catch (err) {
        setStatus(
          statusEl,
          `Gagal menyalin ke clipboard (${err.message}). Gunakan tombol Download PNG sebagai alternatif.`,
          'error'
        );
      } finally {
        btnCopy.disabled = false;
      }
    });
  }

  const btnCopyWaText = overlay.querySelector('[data-invoice-action="copy-wa-text"]');
  if (btnCopyWaText) {
    btnCopyWaText.addEventListener('click', async () => {
      btnCopyWaText.disabled = true;
      try {
        const message = buildWaOrderMessage(record, tokoValue);
        if (!navigator?.clipboard?.writeText) {
          throw new Error('Clipboard teks tidak didukung browser ini');
        }
        await navigator.clipboard.writeText(message);
        setStatus(statusEl, 'Teks pesan WA tersalin ke clipboard.', 'ok');
      } catch (err) {
        setStatus(statusEl, `Gagal menyalin teks WA (${err.message}).`, 'error');
      } finally {
        btnCopyWaText.disabled = false;
      }
    });
  }

  const btnOpenWa = overlay.querySelector('[data-invoice-action="open-wa"]');
  if (btnOpenWa) {
    btnOpenWa.addEventListener('click', async () => {
      try {
        const message = buildWaOrderMessage(record, tokoValue);
        const url = buildWaUrl(data.delivery.telepon, message);
        await openExternalUrl(url);
        const waPhone = formatPhoneToWa(data.delivery.telepon);
        setStatus(
          statusEl,
          waPhone ? `Membuka WhatsApp ke ${waPhone}.` : 'Membuka WhatsApp (pilih kontak tujuan).',
          'ok'
        );
      } catch (err) {
        setStatus(statusEl, `Gagal membuka WhatsApp: ${err.message}`, 'error');
      }
    });
  }

  const btnPrintLabel = overlay.querySelector('[data-invoice-action="print-label"]');
  if (btnPrintLabel) {
    btnPrintLabel.addEventListener('click', async () => {
      btnPrintLabel.disabled = true;
      try {
        await cetakLabelPengiriman(record);
        setStatus(statusEl, 'Label pengiriman 58mm dikirim ke printer.', 'ok');
      } catch (err) {
        setStatus(statusEl, `Gagal cetak label: ${err.message}`, 'error');
      } finally {
        btnPrintLabel.disabled = false;
      }
    });
  }

  const btnDownload = overlay.querySelector('[data-invoice-action="download"]');
  if (btnDownload) {
    btnDownload.addEventListener('click', async () => {
      btnDownload.disabled = true;
      try {
        await downloadInvoiceImage(canvas, filename);
        setStatus(statusEl, `PNG berhasil diunduh: ${filename}`, 'ok');
      } catch (err) {
        setStatus(statusEl, `Gagal download PNG: ${err.message}`, 'error');
      } finally {
        btnDownload.disabled = false;
      }
    });
  }

  const btnPrint = overlay.querySelector('[data-invoice-action="print"]');
  if (btnPrint && typeof onCetakStruk === 'function') {
    btnPrint.addEventListener('click', async () => {
      btnPrint.disabled = true;
      try {
        await onCetakStruk();
        setStatus(statusEl, 'Perintah cetak struk dikirim.', 'ok');
      } catch (err) {
        setStatus(statusEl, `Gagal cetak struk: ${err.message}`, 'error');
      } finally {
        btnPrint.disabled = false;
      }
    });
  }

  // Fokus tombol salin agar langsung siap dipakai keyboard
  btnCopy?.focus();
}
