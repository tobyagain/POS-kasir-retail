// UI Shift — Buka/tutup shift dengan preview selisih real-time dan riwayat lengkap
import { bukaShift, tutupShift, getShiftTerbuka, listShifts } from '../services/shiftService.js';
import { listPenjualan } from '../services/saleService.js';
import { listCashflow } from '../services/cashflowService.js';
import { getBackupStatus, performBackup } from '../services/backupService.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { alokasiPembayaranNetto, omzetBarang, totalOngkir } from '../core/reports.js';
import { escapeHtml, formatRupiah, formatWaktu, formatJam, showToast } from './utils.js';

export async function initShiftUI() {
  const shiftAktif = await getShiftTerbuka();

  if (shiftAktif) {
    await renderShiftAktif(shiftAktif);
  } else {
    await renderFormBuka();
  }
}

function renderSelisihBadge(selisih) {
  if (selisih === null || selisih === undefined) return '<span class="text-gray">-</span>';
  if (selisih === 0) return '<span class="badge badge-success num">Rp 0 (Pas)</span>';
  if (selisih > 0) return `<span class="badge badge-info num">+${formatRupiah(selisih)} (Lebih)</span>`;
  return `<span class="badge badge-danger num">${formatRupiah(selisih)} (Kurang)</span>`;
}

async function renderFormBuka() {
  const riwayat = await listShifts({ limit: 15 });
  const lastShift = riwayat[0] || null;
  const defaultKasir = lastShift?.kasir || '';
  const defaultModal = Number.isSafeInteger(lastShift?.modalAwal) && lastShift.modalAwal >= 0
    ? lastShift.modalAwal
    : 250000;

  const container = document.querySelector('[data-panel="shift"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div>
          <h2 class="page-title">Shift Kasir</h2>
          <div class="page-subtitle">Buka shift sebelum bertransaksi dan pantau riwayat penutupan shift</div>
        </div>
      </div>

      <div class="page-scroll">
        <div class="split-aside">
          <div class="card">
            <h3 class="card-title">Buka Shift Baru</h3>
            <form id="form-buka-shift">
              <div class="mb-1">
                <label>Nama Kasir <span class="text-red">*</span></label>
                <input type="text" name="kasir" required value="${escapeHtml(defaultKasir)}" placeholder="Misal: kasir" style="width:100%;">
              </div>
              <div class="mb-2">
                <label>Modal Awal Laci (Rp) <span class="text-red">*</span></label>
                <input type="text" inputmode="numeric" name="modalAwal" class="num" required value="${defaultModal.toLocaleString('id-ID')}" style="width:100%; text-align:right; font-weight:700; font-size:16px;">
              </div>
              <button type="submit" class="primary" style="width:100%; padding:12px;">Buka Shift</button>
            </form>
          </div>

          <div class="card">
            <h3 class="card-title">Riwayat Shift (${riwayat.length})</h3>
            ${riwayat.length === 0 ? `
              <div class="text-center text-gray" style="padding:2.5rem;">Belum ada riwayat shift</div>
            ` : `
              <div class="table-wrap" style="max-height:520px;">
                <table>
                  <thead>
                    <tr>
                      <th>Kasir</th>
                      <th>Buka</th>
                      <th>Tutup</th>
                      <th class="text-right">Omzet</th>
                      <th>Per Metode</th>
                      <th class="text-right">Selisih</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${riwayat.map(s => `
                      <tr>
                        <td style="font-weight:600;">${escapeHtml(s.kasir)}</td>
                        <td style="color:var(--text-soft);">${formatWaktu(s.buka)}</td>
                        <td style="color:var(--text-soft);">${s.tutup ? formatWaktu(s.tutup) : '-'}</td>
                        <td class="text-right font-bold">${s.ringkasan ? formatRupiah(s.ringkasan.omzetBarang ?? s.ringkasan.omzet) : '-'}${s.ringkasan?.totalOngkir > 0 ? `<div style="font-size:11px; color:var(--text-mute);">+ Ongkir ${formatRupiah(s.ringkasan.totalOngkir)}</div>` : ''}</td>
                        <td style="font-size:12px; color:var(--text-soft);">${s.ringkasan?.perMetode ? escapeHtml(formatPerMetodeCompact(s.ringkasan.perMetode)) : '-'}</td>
                        <td class="text-right">${renderSelisihBadge(s.selisih)}</td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            `}
          </div>
        </div>
      </div>
    </div>
  `;

  const formBukaShift = document.getElementById('form-buka-shift');
  bindNumericInput(formBukaShift.querySelector('[name="modalAwal"]'));
  formBukaShift.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    try {
      await bukaShift({
        kasir: form.kasir.value.trim(),
        modalAwal: readNumericInput(form.modalAwal)
      });
      await window.refreshTopbar?.();
      showToast('Shift dibuka', 'success');
      initShiftUI();
    } catch (err) {
      showToast('Gagal: ' + err.message, 'error');
    }
  };

  const kasirInput = formBukaShift.querySelector('[name="kasir"]');
  const modalInput = formBukaShift.querySelector('[name="modalAwal"]');
  if (kasirInput) {
    kasirInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        modalInput?.focus();
      }
    });
  }
}

async function renderShiftAktif(shift) {
  const sales = await listPenjualan({ shiftId: shift.id, includeVoid: true });
  const salesValid = sales.filter(s => !s.void);
  const salesVoid = sales.filter(s => s.void);
  const cashflows = await listCashflow({ shiftId: shift.id });

  const totalTransaksi = salesValid.length;
  const totalVoid = salesVoid.length;
  const totalOmzet = salesValid.reduce((sum, s) => sum + s.totalNetto, 0);
  const totalOmzetBarang = omzetBarang(salesValid);
  const totalOngkirShift = totalOngkir(salesValid);

  const { hitungKasSistem, totalTunaiPenjualan, totalKasManual, PECAHAN_RUPIAH, hitungTotalPecahan } = await import('../core/shift.js');
  const kasSistem = hitungKasSistem(shift, sales, cashflows);
  const totalTunai = totalTunaiPenjualan(sales);
  const { masuk: kasMasuk, keluar: kasKeluar } = totalKasManual(cashflows);
  const backupStatus = await getBackupStatus();
  const backupHintText = backupStatus.autoBackupOnShiftClose
    ? (backupStatus.hasFolder
        ? `Auto-backup aktif: otomatis simpan ke folder "${escapeHtml(backupStatus.folderName)}" saat shift ditutup.`
        : 'Auto-backup aktif: otomatis unduh file JSON saat shift ditutup (atur folder PC di Pengaturan).')
    : 'Auto-backup saat tutup shift sedang nonaktif (dapat diaktifkan di Pengaturan).';

  const container = document.querySelector('[data-panel="shift"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="card" style="background:linear-gradient(135deg, var(--accent) 0%, var(--accent-hover) 100%); color:#fff; border:none; flex-shrink:0;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:1rem;">
          <div>
            <div style="font-size:11px; opacity:0.88; font-weight:700; letter-spacing:0.06em; text-transform:uppercase;">Shift Sedang Berjalan</div>
            <div style="font-size:24px; font-weight:800; margin:2px 0;">${escapeHtml(shift.kasir)}</div>
            <div style="font-size:13px; opacity:0.9;">Buka: ${formatWaktu(shift.buka)} · Modal Awal: <strong class="num">${formatRupiah(shift.modalAwal)}</strong></div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:11px; opacity:0.88; font-weight:700; text-transform:uppercase;">Kas Sistem di Laci</div>
            <div class="num" style="font-size:28px; font-weight:800;">${formatRupiah(kasSistem)}</div>
          </div>
        </div>
      </div>

      <div class="page-scroll">
        <div class="kpi-grid mb-2">
          <div class="kpi-card">
            <div class="kpi-label">Transaksi Valid</div>
            <div class="kpi-value">${totalTransaksi}</div>
            <div class="kpi-sub">${totalVoid > 0 ? `${totalVoid} transaksi void` : 'Tanpa void'}</div>
          </div>
          <div class="kpi-card kpi-card--ok">
            <div class="kpi-label">Omzet Barang</div>
            <div class="kpi-value" style="color:var(--ok-text);">${formatRupiah(totalOmzetBarang)}</div>
            <div class="kpi-sub">${totalOngkirShift > 0 ? `+ Ongkir ${formatRupiah(totalOngkirShift)} (Total ${formatRupiah(totalOmzet)})` : 'Semua metode bayar'}</div>
          </div>
          <div class="kpi-card kpi-card--accent">
            <div class="kpi-label">Tunai Terkumpul</div>
            <div class="kpi-value" style="color:var(--accent-text);">${formatRupiah(totalTunai)}</div>
            <div class="kpi-sub">Netto masuk laci</div>
          </div>
          <div class="kpi-card kpi-card--modal">
            <div class="kpi-label">Kas Sistem</div>
            <div class="kpi-value">${formatRupiah(kasSistem)}</div>
            <div class="kpi-sub">Modal + Tunai + Masuk − Keluar</div>
          </div>
        </div>

        <div class="split-2 mb-2">
          <div class="card">
            <h3 class="card-title">Rincian per Metode Bayar</h3>
            ${renderPerMetode(salesValid)}
          </div>

          <div class="card">
            <h3 class="card-title">Aliran Kas Laci (INV-4)</h3>
            <div style="display:flex; justify-content:space-between; padding:7px 0; border-bottom:1px solid var(--border);">
              <span style="color:var(--text-soft);">Modal Awal</span>
              <span class="num font-bold">${formatRupiah(shift.modalAwal)}</span>
            </div>
            <div style="display:flex; justify-content:space-between; padding:7px 0; border-bottom:1px solid var(--border);">
              <span style="color:var(--text-soft);">Penjualan Tunai Netto</span>
              <span class="num font-bold" style="color:var(--ok);">+${formatRupiah(totalTunai)}</span>
            </div>
            <div style="display:flex; justify-content:space-between; padding:7px 0; border-bottom:1px solid var(--border);">
              <span style="color:var(--text-soft);">Kas Masuk Manual</span>
              <span class="num font-bold" style="color:var(--ok);">+${formatRupiah(kasMasuk)}</span>
            </div>
            <div style="display:flex; justify-content:space-between; padding:7px 0; border-bottom:1px solid var(--border);">
              <span style="color:var(--text-soft);">Kas Keluar Manual</span>
              <span class="num font-bold" style="color:var(--danger);">-${formatRupiah(kasKeluar)}</span>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; background:var(--accent-soft); padding:10px 12px; border-radius:8px; margin-top:8px;">
              <span style="font-weight:700; color:var(--accent-text);">Kas Sistem Seharusnya</span>
              <span class="num" style="font-weight:800; font-size:18px; color:var(--accent-text);">${formatRupiah(kasSistem)}</span>
            </div>
          </div>
        </div>

        ${salesValid.length > 0 ? `
          <div class="card mb-2">
            <h3 class="card-title">5 Transaksi Terakhir</h3>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>No. Struk</th>
                    <th>Waktu</th>
                    <th class="text-right">Item</th>
                    <th class="text-right">Total</th>
                    <th>Metode</th>
                  </tr>
                </thead>
                <tbody>
                  ${salesValid.slice(0, 5).map(s => `
                    <tr>
                      <td style="font-weight:600;">${escapeHtml(s.noStruk)}</td>
                      <td style="color:var(--text-soft);">${formatJam(s.tanggal)}</td>
                      <td class="text-right">${s.items.length} item</td>
                      <td class="text-right font-bold">${formatRupiah(s.totalNetto)}</td>
                      <td style="text-transform:capitalize;">${escapeHtml(s.pembayaran.map(p => p.metode).join(', '))}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        ` : ''}

        <div class="card notice-warn">
          <h3 style="color:var(--warn-text); font-size:16px; margin-bottom:0.75rem;">Tutup Shift</h3>
          <div style="background:var(--surface); padding:0.9rem 1rem; border-radius:8px; margin-bottom:1rem; border:1px solid var(--warn-border);">
            <div style="display:flex; justify-content:space-between; margin-bottom:4px; font-size:13.5px;">
              <span>Kas Sistem (dihitung otomatis):</span>
              <strong class="num" style="color:var(--accent-text);">${formatRupiah(kasSistem)}</strong>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:13.5px;">
              <span>Preview Selisih:</span>
              <strong id="shift-selisih-preview" class="num" style="color:var(--text-mute);">Isi kas fisik di bawah</strong>
            </div>
            <div id="shift-autobackup-hint" style="font-size:12px; color:var(--text-soft); margin-top:8px; padding-top:8px; border-top:1px solid var(--border);">
              ${backupHintText}
            </div>
          </div>

          <details class="denom-details" id="shift-denom-calc">
            <summary>
              <span>Kalkulator Pecahan Kas (Opsional)</span>
              <span class="num" id="shift-denom-summary" style="color:var(--accent-text);">Rp 0</span>
            </summary>
            <div class="denom-grid">
              ${PECAHAN_RUPIAH.map(p => `
                <label class="denom-row" style="margin:0;">
                  <span class="denom-label num">${p.toLocaleString('id-ID')}</span>
                  <input type="text" inputmode="numeric" class="denom-input num" data-denom="${p}" placeholder="0" aria-label="Jumlah lembar/koin Rp ${p.toLocaleString('id-ID')}">
                </label>
              `).join('')}
            </div>
            <div class="denom-foot">
              <span>Total Hitungan Pecahan: <strong id="shift-denom-total" class="num">Rp 0</strong></span>
              <button type="button" class="secondary btn-sm" id="shift-denom-reset">Reset Pecahan</button>
            </div>
          </details>

          <form id="form-tutup-shift" style="display:flex; gap:1rem; align-items:flex-end; flex-wrap:wrap;">
            <div style="flex:1; min-width:220px;">
              <label>Kas Fisik di Laci (Hitung Manual) <span class="text-red">*</span></label>
              <input type="text" inputmode="numeric" name="kasFisik" class="num" required placeholder="0" style="width:100%; font-size:17px; font-weight:700; text-align:right;">
            </div>
            <button type="submit" class="primary" style="padding:12px 26px; background:var(--danger);" id="btn-tutup-shift">Tutup Shift</button>
          </form>
        </div>
      </div>
    </div>
  `;

  const formTutupShift = document.getElementById('form-tutup-shift');
  const kasFisikInput = formTutupShift.querySelector('[name="kasFisik"]');
  const selisihPreview = document.getElementById('shift-selisih-preview');
  bindNumericInput(kasFisikInput);

  const updateSelisihPreview = () => {
    const raw = kasFisikInput.value.replace(/\D/g, '');
    if (!raw) {
      selisihPreview.textContent = 'Isi kas fisik di bawah';
      selisihPreview.style.color = 'var(--text-mute)';
      return;
    }
    const sel = Number(raw) - kasSistem;
    if (sel === 0) {
      selisihPreview.textContent = 'Rp 0 (Pas)';
      selisihPreview.style.color = 'var(--ok)';
    } else if (sel > 0) {
      selisihPreview.textContent = `+${formatRupiah(sel)} (Lebih)`;
      selisihPreview.style.color = 'var(--accent-text)';
    } else {
      selisihPreview.textContent = `${formatRupiah(sel)} (Kurang)`;
      selisihPreview.style.color = 'var(--danger)';
    }
  };

  kasFisikInput?.addEventListener('input', updateSelisihPreview);

  const denomWrap = document.getElementById('shift-denom-calc');
  const denomTotalEl = document.getElementById('shift-denom-total');
  const denomSummaryEl = document.getElementById('shift-denom-summary');
  const denomResetBtn = document.getElementById('shift-denom-reset');
  const recalcDenom = () => {
    if (!denomWrap) return;
    const counts = {};
    denomWrap.querySelectorAll('input[data-denom]').forEach((inp) => {
      const clean = inp.value.replace(/\D/g, '');
      if (inp.value !== clean) inp.value = clean;
      counts[inp.dataset.denom] = clean ? parseInt(clean, 10) : 0;
    });
    const total = hitungTotalPecahan(counts);
    const fmt = formatRupiah(total);
    if (denomTotalEl) denomTotalEl.textContent = fmt;
    if (denomSummaryEl) denomSummaryEl.textContent = fmt;
    if (kasFisikInput) {
      kasFisikInput.value = total > 0 ? total.toLocaleString('id-ID') : '';
      updateSelisihPreview();
    }
  };
  denomWrap?.addEventListener('input', (e) => {
    if (e.target.closest('input[data-denom]')) recalcDenom();
  });
  denomResetBtn?.addEventListener('click', () => {
    denomWrap?.querySelectorAll('input[data-denom]').forEach((inp) => { inp.value = ''; });
    recalcDenom();
    if (kasFisikInput) {
      kasFisikInput.value = '0';
      updateSelisihPreview();
    }
  });

  formTutupShift.onsubmit = async (e) => {
    e.preventDefault();
    const kasFisik = readNumericInput(kasFisikInput);
    const selisih = kasFisik - kasSistem;

    const konfirm = confirm(`Tutup shift?\n\nKas Sistem: ${formatRupiah(kasSistem)}\nKas Fisik: ${formatRupiah(kasFisik)}\nSelisih: ${formatRupiah(selisih)} ${selisih > 0 ? '(lebih)' : selisih < 0 ? '(kurang)' : '(pas)'}\n\nLanjutkan?`);
    if (!konfirm) return;

    try {
      await tutupShift(shift.id, kasFisik);

      let backupMsg = '';
      try {
        const bStatus = await getBackupStatus();
        if (bStatus.autoBackupOnShiftClose) {
          const bRes = await performBackup({ label: 'shift' });
          backupMsg = bRes.method === 'folder'
            ? ` · Backup tersimpan ke folder "${bRes.folderName}"`
            : ` · Backup terunduh (${bRes.filename})`;
        }
      } catch (bErr) {
        console.warn('Auto-backup saat tutup shift gagal:', bErr);
        backupMsg = ' · Auto-backup gagal, silakan backup manual';
      }

      await window.refreshTopbar?.();
      showToast(`Shift ditutup — Selisih ${formatRupiah(selisih)}${backupMsg}`, selisih === 0 ? 'success' : 'warn');
      initShiftUI();
    } catch (err) {
      showToast('Gagal: ' + err.message, 'error');
    }
  };
}

function renderPerMetode(sales) {
  const counts = {};
  for (const s of sales) {
    for (const p of alokasiPembayaranNetto(s)) {
      if (!counts[p.metode]) counts[p.metode] = { count: 0, total: 0 };
      counts[p.metode].count++;
      counts[p.metode].total += p.jumlah;
    }
  }
  const entries = Object.entries(counts).sort((a, b) => b[1].total - a[1].total);
  if (entries.length === 0) {
    return '<div class="text-gray text-center" style="font-size:13px; padding:1.5rem;">Belum ada transaksi</div>';
  }
  return entries.map(([metode, { count, total }]) => `
    <div style="display:flex; justify-content:space-between; padding:8px 0; border-bottom:1px solid var(--border);">
      <span style="color:var(--text-soft); text-transform:capitalize; font-weight:600;">${escapeHtml(metode)}</span>
      <span style="font-size:12px; color:var(--text-mute); margin:0 12px;">${count}x</span>
      <span class="num font-bold" style="margin-left:auto;">${formatRupiah(total)}</span>
    </div>
  `).join('');
}

function formatPerMetodeCompact(perMetode) {
  return Object.entries(perMetode)
    .map(([metode, d]) => `${metode} ${formatRupiah(d.total)}`)
    .join(' · ');
}

window.initShiftUI = initShiftUI;
