// UI Laporan — HPP (modal restock), margin, payment share bar, rincian produk, rekap harian, Export CSV
import { laporanOmzetProfit, laporanStokMenurun, laporanNilaiAsetStok } from '../services/reportService.js';
import { buildLaporanCSV } from '../core/reports.js';
import { escapeHtml, formatRupiah, formatWaktu, getTodayDateInput, parseDateInputLocal, showToast } from './utils.js';

let lastLaporanState = null;

function bindLaporanPanelDelegation() {
  const panel = document.querySelector('[data-panel="laporan"]');
  if (!panel || panel.dataset.laporanBound === '1') return;
  panel.dataset.laporanBound = '1';

  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action-laporan]');
    if (!btn) return;
    const action = btn.dataset.actionLaporan;
    if (action === 'hari-ini') window.laporanHariIni();
    if (action === '7-hari') setRentangCepat(6);
    if (action === 'bulan-ini') setBulanIni();
    if (action === 'export-csv') exportLaporanCSV();
  });
}

export async function initLaporanUI() {
  bindLaporanPanelDelegation();
  await renderLaporan();
}

async function renderLaporan() {
  const today = getTodayDateInput();
  const container = document.querySelector('[data-panel="laporan"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div>
          <h2 class="page-title">Laporan &amp; Analisis</h2>
          <div class="page-subtitle">Pantau omzet, total HPP untuk belanja stok kembali, margin, dan rekap harian</div>
        </div>
      </div>

      <div class="page-scroll">
        <div class="card mb-2">
          <form id="form-rentang" style="display:flex; flex-wrap:wrap; gap:10px; align-items:end;">
            <div>
              <label>Dari Tanggal</label>
              <input type="date" name="dari" value="${today}" required style="width:150px;">
            </div>
            <div>
              <label>Sampai Tanggal</label>
              <input type="date" name="sampai" value="${today}" required style="width:150px;">
            </div>
            <button type="submit" class="primary" style="white-space:nowrap;">Lihat Laporan</button>
            <div style="display:flex; gap:6px;">
              <button type="button" class="secondary" data-action-laporan="hari-ini" style="white-space:nowrap;">Hari Ini</button>
              <button type="button" class="secondary" data-action-laporan="7-hari" style="white-space:nowrap;">7 Hari</button>
              <button type="button" class="secondary" data-action-laporan="bulan-ini" style="white-space:nowrap;">Bulan Ini</button>
            </div>
            <button type="button" class="secondary" id="btn-export-laporan-csv" data-action-laporan="export-csv" style="white-space:nowrap; margin-left:auto;" disabled>Export CSV</button>
          </form>
          <div id="hasil-laporan" class="mt-2"></div>
        </div>

        <div class="card mb-2">
          <h3 class="card-title">Rincian Penjualan &amp; HPP per Produk</h3>
          <div id="rincian-produk-content"></div>
        </div>

        <div class="card mb-2">
          <h3 class="card-title">Rekap Harian</h3>
          <div id="rekap-harian-content"></div>
        </div>

        <div class="card mb-2">
          <details id="rincian-transaksi-details">
            <summary style="color:var(--text); font-size:15px; font-weight:700; cursor:pointer;">Rincian per Transaksi (<span id="rincian-transaksi-count">0</span>)</summary>
            <div id="rincian-transaksi-content" class="mt-1"></div>
          </details>
        </div>

        <div class="card mb-2">
          <h3 class="card-title">Stok Menipis</h3>
          <div id="stok-menipis-content"></div>
        </div>
      </div>
    </div>
  `;

  document.getElementById('form-rentang').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    const dariLabel = form.dari.value;
    const sampaiLabel = form.sampai.value;
    const dari = parseDateInputLocal(dariLabel, false);
    const sampai = parseDateInputLocal(sampaiLabel, true);

    if (!Number.isFinite(dari) || !Number.isFinite(sampai)) {
      document.getElementById('hasil-laporan').innerHTML = '<div class="notice-danger">Tanggal tidak valid</div>';
      return;
    }
    if (dari > sampai) {
      document.getElementById('hasil-laporan').innerHTML = '<div class="notice-danger">"Dari Tanggal" tidak boleh lebih besar dari "Sampai Tanggal"</div>';
      return;
    }

    await muatLaporanPeriode(dari, sampai, dariLabel, sampaiLabel);
  };

  await loadStokMenurun();
  await muatLaporanPeriode(
    parseDateInputLocal(today, false),
    parseDateInputLocal(today, true),
    today,
    today
  );
}

window.laporanHariIni = () => {
  setRentangCepat(0);
};

function setRentangCepat(daysBack) {
  const form = document.getElementById('form-rentang');
  if (!form) return;
  const end = new Date();
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - daysBack);
  form.dari.value = getTodayDateInput(start);
  form.sampai.value = getTodayDateInput(end);
  form.requestSubmit();
}

function setBulanIni() {
  const form = document.getElementById('form-rentang');
  if (!form) return;
  const end = new Date();
  const start = new Date(end.getFullYear(), end.getMonth(), 1);
  form.dari.value = getTodayDateInput(start);
  form.sampai.value = getTodayDateInput(end);
  form.requestSubmit();
}

async function muatLaporanPeriode(dari, sampai, dariLabel, sampaiLabel) {
  const hasil = document.getElementById('hasil-laporan');
  const produkEl = document.getElementById('rincian-produk-content');
  const harianEl = document.getElementById('rekap-harian-content');
  const trxEl = document.getElementById('rincian-transaksi-content');
  const trxCountEl = document.getElementById('rincian-transaksi-count');
  const exportBtn = document.getElementById('btn-export-laporan-csv');
  if (exportBtn) exportBtn.disabled = true;

  hasil.innerHTML = '<div class="text-center text-gray" style="padding:1rem;">Memuat laporan...</div>';
  produkEl.innerHTML = '<div class="text-center text-gray" style="padding:1rem;">Memuat...</div>';
  harianEl.innerHTML = '<div class="text-center text-gray" style="padding:1rem;">Memuat...</div>';

  try {
    const [laporan, nilaiAset] = await Promise.all([
      laporanOmzetProfit(dari, sampai),
      laporanNilaiAsetStok()
    ]);
    lastLaporanState = {
      dariLabel,
      sampaiLabel,
      laporan,
      rincianProduk: laporan.rincianProduk || [],
      rekapHarian: laporan.rekapHarian || []
    };
    if (exportBtn) exportBtn.disabled = false;

    renderLaporanOmzet(hasil, laporan, nilaiAset);
    renderRincianProduk(produkEl, laporan.rincianProduk || [], laporan);
    renderRekapHarian(harianEl, laporan.rekapHarian || [], laporan);
    if (trxCountEl) trxCountEl.textContent = String((laporan.rincianTransaksi || []).length);
    renderRincianTransaksi(trxEl, laporan.rincianTransaksi || []);
  } catch (err) {
    lastLaporanState = null;
    hasil.innerHTML = `<div class="notice-danger">Error: ${escapeHtml(err.message)}</div>`;
    produkEl.innerHTML = `<div class="notice-danger">Error: ${escapeHtml(err.message)}</div>`;
    harianEl.innerHTML = `<div class="notice-danger">Error: ${escapeHtml(err.message)}</div>`;
  }
}

function formatMargin(laba, omzet) {
  if (!omzet || omzet <= 0) return '0%';
  const pct = Math.round((laba / omzet) * 1000) / 10;
  return `${pct.toLocaleString('id-ID')}%`;
}

const METODE_COLOR = {
  tunai: '#059669',
  qris: '#0d9488',
  transfer: '#0284c7',
  kartu: '#6366f1'
};

function renderPaymentShare(perMetode, totalOmzet) {
  const entries = Object.entries(perMetode || {}).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return '<div class="text-gray">Belum ada penjualan</div>';
  const denom = totalOmzet > 0 ? totalOmzet : entries.reduce((s, [, v]) => s + v, 0);

  return `
    ${denom > 0 ? `
      <div class="share-bar">
        ${entries.map(([m, total]) => {
          const pct = (total / denom) * 100;
          const color = METODE_COLOR[m] || '#64748b';
          return `<div class="share-bar-seg" style="width:${pct.toFixed(2)}%; background:${color};" title="${escapeHtml(m)}: ${pct.toFixed(1)}%"></div>`;
        }).join('')}
      </div>
    ` : ''}
    ${entries.map(([metode, total]) => {
      const pct = denom > 0 ? Math.round((total / denom) * 1000) / 10 : 0;
      const color = METODE_COLOR[metode] || '#64748b';
      return `
        <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid var(--border);">
          <span style="display:flex; align-items:center; gap:7px; text-transform:capitalize;">
            <span style="width:9px; height:9px; border-radius:50%; background:${color}; display:inline-block;"></span>
            <span>${escapeHtml(metode)}</span>
            <span style="font-size:11.5px; color:var(--text-mute);">(${pct.toLocaleString('id-ID')}%)</span>
          </span>
          <strong class="num">${formatRupiah(total)}</strong>
        </div>
      `;
    }).join('')}
  `;
}

function renderLaporanOmzet(hasil, laporan, nilaiAset = null) {
  const omzetBarang = laporan.omzetBarang ?? laporan.omzet ?? 0;
  const omzetBrutoBarang = laporan.omzetBrutoBarang ?? omzetBarang;
  const totalRetur = Number(laporan.totalRetur || 0);
  const jumlahRetur = Number(laporan.jumlahRetur || 0);
  const totalOngkir = Number(laporan.totalOngkir || 0);
  const totalPenerimaan = laporan.totalPenerimaan ?? (omzetBarang + totalOngkir);
  const deliveryInfo = laporan.delivery || null;
  const margin = formatMargin(laporan.labaKotor, omzetBarang);
  const pengeluaran = laporan.pengeluaranOperasional || [];

  hasil.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card kpi-card--accent">
        <div class="kpi-label" style="color:var(--accent-text);">OMZET BERSIH</div>
        <div class="kpi-value">${formatRupiah(omzetBarang)}</div>
        <div class="kpi-sub">${laporan.totalTransaksi} transaksi · ${laporan.totalQty} qty</div>
        ${jumlahRetur > 0 ? `<div class="kpi-sub" style="margin-top:2px;">Setelah retur -${formatRupiah(totalRetur)} (${jumlahRetur} retur)</div>` : ''}
        ${totalOngkir > 0 ? `<div class="kpi-sub" style="margin-top:2px;">+ Ongkir ${formatRupiah(totalOngkir)} (diterima ${formatRupiah(totalPenerimaan)})</div>` : ''}
      </div>

      ${jumlahRetur > 0 ? `
      <div class="kpi-card kpi-card--danger">
        <div class="kpi-label" style="color:var(--danger);">RETUR PENJUALAN</div>
        <div class="kpi-value" style="color:var(--danger);">-${formatRupiah(totalRetur)}</div>
        <div class="kpi-sub">${jumlahRetur} transaksi retur</div>
      </div>
      ` : ''}

      <div class="kpi-card kpi-card--modal">
        <div class="kpi-label" style="color:var(--accent-text);">TOTAL HPP (MODAL)</div>
        <div class="kpi-value">${formatRupiah(laporan.totalHpp)}</div>
        <div class="kpi-sub">Dana restock / modal terjual</div>
      </div>

      <div class="kpi-card kpi-card--ok">
        <div class="kpi-label" style="color:#065f46;">LABA KOTOR</div>
        <div class="kpi-value" style="color:#065f46;">${formatRupiah(laporan.labaKotor)}</div>
        <div class="kpi-sub">Margin ${margin}</div>
      </div>

      <div class="kpi-card kpi-card--warn">
        <div class="kpi-label" style="color:#92400e;">BIAYA OPERASIONAL</div>
        <div class="kpi-value" style="color:#92400e;">${formatRupiah(laporan.biayaOperasional)}</div>
        <div class="kpi-sub">${pengeluaran.length} pengeluaran</div>
      </div>

      <div class="kpi-card kpi-card--ok" style="border-width:1.5px;">
        <div class="kpi-label" style="color:#065f46;">LABA BERSIH</div>
        <div class="kpi-value" style="color:#065f46;">${formatRupiah(laporan.labaBersih)}</div>
        <div class="kpi-sub">Kotor - Operasional</div>
      </div>

      ${nilaiAset ? `
      <div class="kpi-card">
        <div class="kpi-label">NILAI ASET STOK</div>
        <div class="kpi-value">${formatRupiah(nilaiAset.totalNilaiAset)}</div>
        <div class="kpi-sub">${nilaiAset.jumlahSkuAktif} SKU aktif &middot; Jual ${formatRupiah(nilaiAset.totalNilaiJualPotensial)}${nilaiAset.jumlahSkuMinus > 0 ? ` &middot; ${nilaiAset.jumlahSkuMinus} minus` : ''}</div>
      </div>
      ` : ''}
    </div>

    ${deliveryInfo?.jumlahDelivery > 0 ? `
      <div style="margin-top:0.75rem; padding:0.7rem 1rem; background:var(--accent-soft); border:1px solid var(--accent-border); border-radius:8px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; font-size:13px; color:var(--accent-text);">
        <span><strong>Ringkasan Delivery:</strong> ${deliveryInfo.jumlahDelivery} order delivery</span>
        <span class="num">Omzet barang: <strong>${formatRupiah(deliveryInfo.omzetBarangDelivery)}</strong> · Total ongkir: <strong>${formatRupiah(deliveryInfo.totalOngkirDelivery)}</strong></span>
      </div>
    ` : ''}

    <div class="split-2 mt-2">
      <div style="padding:1rem; background:var(--surface-2); border:1px solid var(--border); border-radius:8px;">
        <div style="font-size:12px; color:var(--text-soft); font-weight:700; margin-bottom:8px;">RINGKASAN KEUANGAN &amp; ALOKASI MODAL</div>
        ${jumlahRetur > 0 ? `
          <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border);">
            <span>Omzet Barang Sebelum Retur</span>
            <span class="num">${formatRupiah(omzetBrutoBarang)}</span>
          </div>
          <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border); color:var(--danger);">
            <span>Retur Penjualan (${jumlahRetur} retur)</span>
            <strong class="num">-${formatRupiah(totalRetur)}</strong>
          </div>
        ` : ''}
        <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border);">
          <span>Omzet Barang Netto</span>
          <strong class="num">${formatRupiah(omzetBarang)}</strong>
        </div>
        ${totalOngkir > 0 ? `
          <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border); color:var(--text-soft);">
            <span>Ongkir (Pass-through)</span>
            <span class="num">${formatRupiah(totalOngkir)}</span>
          </div>
        ` : ''}
        ${laporan.totalDiskon > 0 ? `
          <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border); color:var(--text-soft);">
            <span>Total Diskon Diberikan</span>
            <span class="num">-${formatRupiah(laporan.totalDiskon)}</span>
          </div>
        ` : ''}
        <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border); color:var(--accent-text);">
          <span><strong>Total HPP (Modal Belanja Stok)</strong></span>
          <strong class="num">${formatRupiah(laporan.totalHpp)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border);">
          <span>Laba Kotor (Margin ${margin})</span>
          <strong class="num" style="color:var(--ok);">${formatRupiah(laporan.labaKotor)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border);">
          <span>Biaya Operasional</span>
          <strong class="num" style="color:var(--warn);">-${formatRupiah(laporan.biayaOperasional)}</strong>
        </div>
        ${pengeluaran.length > 0 ? `
          <div style="padding:6px 0 6px 10px; border-bottom:1px solid var(--border); font-size:12px; color:var(--text-soft);">
            ${pengeluaran.map(c => `
              <div style="display:flex; justify-content:space-between; margin:2px 0;">
                <span>${formatWaktu(c.tanggal)} · ${escapeHtml(c.keterangan || 'Operasional')}</span>
                <span class="num">${formatRupiah(c.nominal)}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
        <div style="display:flex; justify-content:space-between; padding:8px 0 2px; font-size:15px;">
          <strong>Laba Bersih</strong>
          <strong class="num" style="color:var(--ok);">${formatRupiah(laporan.labaBersih)}</strong>
        </div>
      </div>

      <div style="padding:1rem; background:var(--surface-2); border:1px solid var(--border); border-radius:8px;">
        <div style="font-size:12px; color:var(--text-soft); font-weight:700; margin-bottom:8px;">PENERIMAAN PER METODE BAYAR</div>
        ${renderPaymentShare(laporan.perMetode, totalPenerimaan)}
      </div>
    </div>

    ${laporan.totalTransaksi === 0 ? `
      <div class="text-center text-gray" style="padding:1.25rem; margin-top:0.5rem;">
        Tidak ada transaksi di periode ini
      </div>
    ` : ''}
  `;
}

function renderRincianProduk(container, produk, laporan) {
  if (produk.length === 0) {
    container.innerHTML = '<div class="text-center text-gray" style="padding:1.75rem;">Tidak ada produk terjual di periode ini</div>';
    return;
  }
  container.innerHTML = `
    <div class="table-wrap" style="max-height:360px;">
      <table style="font-size:13px;">
        <thead>
          <tr>
            <th>Produk</th>
            <th class="text-right">Qty</th>
            <th class="text-right">Omzet</th>
            <th class="text-right">HPP (Modal)</th>
            <th class="text-right">Laba</th>
            <th class="text-right">Margin</th>
          </tr>
        </thead>
        <tbody>
          ${produk.map(p => `
            <tr>
              <td style="font-weight:600; color:var(--text);">${escapeHtml(p.nama)}</td>
              <td class="text-right"><span class="badge badge-success">${p.totalQty}</span></td>
              <td class="text-right">${formatRupiah(p.totalOmzet)}</td>
              <td class="text-right" style="color:var(--text-soft);">${formatRupiah(p.totalHpp)}</td>
              <td class="text-right font-bold" style="color:${p.totalLaba >= 0 ? 'var(--ok)' : 'var(--danger)'};">${formatRupiah(p.totalLaba)}</td>
              <td class="text-right" style="color:var(--text-soft);">${formatMargin(p.totalLaba, p.totalOmzet)}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td>TOTAL (${produk.length} produk)</td>
            <td class="text-right">${laporan.totalQty}</td>
            <td class="text-right">${formatRupiah(laporan.omzet)}</td>
            <td class="text-right">${formatRupiah(laporan.totalHpp)}</td>
            <td class="text-right" style="color:var(--ok);">${formatRupiah(laporan.labaKotor)}</td>
            <td class="text-right">${formatMargin(laporan.labaKotor, laporan.omzet)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}

function renderRekapHarian(container, harian, laporan) {
  if (harian.length === 0) {
    container.innerHTML = '<div class="text-center text-gray" style="padding:1.75rem;">Tidak ada data harian di periode ini</div>';
    return;
  }
  container.innerHTML = `
    <div class="table-wrap">
      <table style="font-size:13px;">
        <thead>
          <tr>
            <th>Tanggal</th>
            <th class="text-right">Trx</th>
            <th class="text-right">Qty</th>
            <th class="text-right">Omzet</th>
            <th class="text-right">HPP (Modal)</th>
            <th class="text-right">Laba Kotor</th>
            <th class="text-right">Operasional</th>
            <th class="text-right">Laba Bersih</th>
          </tr>
        </thead>
        <tbody>
          ${harian.map(d => `
            <tr>
              <td style="font-weight:600;">${escapeHtml(d.tanggal)}</td>
              <td class="text-right">${d.totalTransaksi}</td>
              <td class="text-right">${d.totalQty}</td>
              <td class="text-right">${formatRupiah(d.omzet)}</td>
              <td class="text-right" style="color:var(--text-soft);">${formatRupiah(d.hpp)}</td>
              <td class="text-right" style="color:var(--ok);">${formatRupiah(d.labaKotor)}</td>
              <td class="text-right" style="color:${d.biayaOperasional > 0 ? 'var(--warn)' : 'var(--text-mute)'};">${formatRupiah(d.biayaOperasional)}</td>
              <td class="text-right font-bold" style="color:${d.labaBersih >= 0 ? 'var(--ok)' : 'var(--danger)'};">${formatRupiah(d.labaBersih)}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td>TOTAL (${harian.length} hari)</td>
            <td class="text-right">${laporan.totalTransaksi}</td>
            <td class="text-right">${laporan.totalQty}</td>
            <td class="text-right">${formatRupiah(laporan.omzet)}</td>
            <td class="text-right">${formatRupiah(laporan.totalHpp)}</td>
            <td class="text-right" style="color:var(--ok);">${formatRupiah(laporan.labaKotor)}</td>
            <td class="text-right" style="color:var(--warn);">${formatRupiah(laporan.biayaOperasional)}</td>
            <td class="text-right" style="color:var(--ok);">${formatRupiah(laporan.labaBersih)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}

function renderRincianTransaksi(container, transaksi) {
  if (transaksi.length === 0) {
    container.innerHTML = '<div class="text-center text-gray" style="padding:1.25rem;">Tidak ada transaksi di periode ini</div>';
    return;
  }
  container.innerHTML = `
    <div class="table-wrap" style="max-height:360px;">
      <table style="font-size:13px;">
        <thead>
          <tr>
            <th>No. Struk</th>
            <th>Waktu</th>
            <th>Kasir</th>
            <th class="text-right">Qty</th>
            <th>Metode</th>
            <th class="text-right">Omzet</th>
            <th class="text-right">HPP</th>
            <th class="text-right">Laba</th>
          </tr>
        </thead>
        <tbody>
          ${transaksi.map(t => `
            <tr>
              <td style="font-weight:600;">${escapeHtml(t.noStruk)}</td>
              <td style="color:var(--text-soft);">${formatWaktu(t.tanggal)}</td>
              <td>${escapeHtml(t.kasir)}</td>
              <td class="text-right">${t.totalQty}</td>
              <td style="text-transform:capitalize;">${escapeHtml(t.metode)}</td>
              <td class="text-right">${formatRupiah(t.omzet)}</td>
              <td class="text-right" style="color:var(--text-soft);">${formatRupiah(t.hpp)}</td>
              <td class="text-right font-bold" style="color:${t.labaKotor >= 0 ? 'var(--ok)' : 'var(--danger)'};">${formatRupiah(t.labaKotor)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

async function loadStokMenurun() {
  const container = document.getElementById('stok-menipis-content');

  try {
    const stok = await laporanStokMenurun();

    if (stok.length === 0) {
      container.innerHTML = '<div class="text-center" style="padding:1.5rem; color:var(--ok); font-weight:600;">Semua stok aman</div>';
    } else {
      container.innerHTML = `
        <div style="font-size:12px; color:var(--text-soft); margin-bottom:8px;">
          Menampilkan ${Math.min(15, stok.length)} dari ${stok.length} produk menipis (daftar lengkap di tab <strong>Stok</strong>).
        </div>
        <div class="table-wrap">
          <table style="font-size:13px;">
            <thead>
              <tr>
                <th>Produk</th>
                <th class="text-right">Stok</th>
                <th class="text-right">Min</th>
              </tr>
            </thead>
            <tbody>
              ${stok.slice(0, 15).map(p => `
                <tr>
                  <td style="font-weight:600; color:var(--text);">${escapeHtml(p.nama)}</td>
                  <td class="text-right"><span class="badge badge-danger">${p.stok} ${escapeHtml(p.satuan)}</span></td>
                  <td class="text-right" style="color:var(--text-soft);">${p.stokMin}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }
  } catch (err) {
    container.innerHTML = `<div class="notice-danger">Error: ${escapeHtml(err.message)}</div>`;
  }
}

function exportLaporanCSV() {
  if (!lastLaporanState) return;
  const csv = buildLaporanCSV(lastLaporanState);
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `laporan-${lastLaporanState.dariLabel}_sd_${lastLaporanState.sampaiLabel}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Laporan CSV diexport', 'success');
}

window.initLaporanUI = initLaporanUI;
window.laporanHariIni = laporanHariIni;
