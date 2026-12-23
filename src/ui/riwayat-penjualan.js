// UI Riwayat Penjualan (di tab Kasir, sub-view)
import { listPenjualan, getPenjualan, voidPenjualan } from '../services/saleService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { cetakStruk } from '../services/printService.js';
import { showInvoiceModal } from './invoice-modal.js';
import { escapeHtml, formatRupiah, formatJam, showToast } from './utils.js';

export async function showRiwayatPenjualan() {
  const shiftAktif = await getShiftTerbuka();

  if (!shiftAktif) {
    showToast('Tidak ada shift terbuka', 'warn');
    return;
  }

  const sales = await listPenjualan({ shiftId: shiftAktif.id, includeVoid: true });
  const validSales = sales.filter(s => !s.void);
  const voidCount = sales.length - validSales.length;
  const totalOmzet = validSales.reduce((sum, s) => sum + Number(s.totalNetto || 0), 0);

  const container = document.querySelector('[data-panel="kasir"]');
  container.innerHTML = `
    <div id="riwayat-penjualan-root" class="page-shell">
      <div class="page-header">
        <div style="display:flex; align-items:center; gap:12px;">
          <button class="secondary" data-action-global="back-kasir">← Kembali ke Kasir</button>
          <div>
            <h2 class="page-title">Riwayat Penjualan Shift</h2>
            <div class="page-subtitle">Kasir: ${escapeHtml(shiftAktif.kasir)}</div>
          </div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          <span class="badge badge-success">${validSales.length} Valid</span>
          ${voidCount > 0 ? `<span class="badge badge-danger">${voidCount} Void</span>` : ''}
          <span class="badge badge-info num">Omzet: ${formatRupiah(totalOmzet)}</span>
        </div>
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
            <tbody>
              ${sales.length === 0 ? '<tr><td colspan="7" class="text-gray text-center" style="padding:2rem;">Belum ada transaksi pada shift ini</td></tr>' : ''}
              ${sales.map(s => {
                const isDelivery = s.tipeOrder === 'delivery' || Boolean(s.delivery);
                const namaPenerima = s.delivery?.nama ? escapeHtml(s.delivery.nama) : '';
                const ongkir = Number(s.ongkir || 0);
                return `
                <tr ${s.void ? 'style="opacity:0.55;"' : ''}>
                  <td style="font-weight:600; ${s.void ? 'text-decoration:line-through;' : ''}">
                    <div>${escapeHtml(s.noStruk)}</div>
                    ${isDelivery ? `
                      <div style="margin-top:3px; display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:11px; font-weight:500;">
                        <span class="badge badge-info" style="font-size:10px; padding:1px 6px;">Delivery</span>
                        ${namaPenerima ? `<span style="color:var(--text-soft);">${namaPenerima}</span>` : ''}
                      </div>
                    ` : ''}
                  </td>
                  <td style="color:var(--text-soft);">${formatJam(s.tanggal)}</td>
                  <td class="text-right">
                    <div>${s.items.length} item</div>
                    ${isDelivery && ongkir > 0 ? `<div style="font-size:11px; color:var(--text-mute);">Ongkir ${formatRupiah(ongkir)}</div>` : ''}
                  </td>
                  <td class="text-right font-bold" style="${s.void ? 'text-decoration:line-through;' : ''}">${formatRupiah(s.totalNetto)}</td>
                  <td style="text-transform:capitalize;">${escapeHtml(s.pembayaran.map(p => p.metode).join(', '))}</td>
                  <td>${s.void ? `<span class="badge badge-danger" title="${escapeHtml(s.voidAlasan || '')}">VOID</span>` : '<span class="badge badge-success">OK</span>'}</td>
                  <td>
                    <div style="display:flex; gap:6px; white-space:nowrap;">
                      ${isDelivery ? `<button class="secondary btn-sm" data-riwayat-invoice="${escapeHtml(s.id)}">Invoice</button>` : ''}
                      <button class="secondary btn-sm" data-action-global="reprint" data-value="${escapeHtml(s.id)}">Cetak</button>
                      ${!s.void ? `<button class="secondary btn-danger btn-sm" data-action-global="void-transaksi" data-value="${escapeHtml(s.id)}" data-value2="${escapeHtml(s.noStruk)}">Void</button>` : ''}
                    </div>
                  </td>
                </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const root = container.querySelector('#riwayat-penjualan-root');
  root.addEventListener('click', async (e) => {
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
}

window.reprintStruk = async (saleId) => {
  try {
    const { getPenjualan } = await import('../services/saleService.js');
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
  const sale = await (await import('../services/saleService.js')).getPenjualan(saleId);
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
    showRiwayatPenjualan();
  } catch (err) {
    showToast('Gagal void: ' + err.message, 'error');
  }
};

window.showRiwayatPenjualan = showRiwayatPenjualan;
