// UI Kas — Ledger kas masuk/keluar non-penjualan dalam shift aktif
import { catatCashflow, listCashflow, KATEGORI_MANUAL, KATEGORI_LABEL } from '../services/cashflowService.js';
import { getShiftTerbuka } from '../services/shiftService.js';
import { bindNumericInput, readNumericInput } from './numeric-input.js';
import { escapeHtml, formatRupiah, formatWaktu, showToast } from './utils.js';

function bindKasPanelDelegation() {
  const panel = document.querySelector('[data-panel="kas"]');
  if (!panel || panel.dataset.kasBound === '1') return;
  panel.dataset.kasBound = '1';

  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action-kas]');
    if (!btn) return;
    if (btn.dataset.actionKas === 'goto-shift') {
      document.querySelector('[data-tab="shift"]')?.click();
    }
  });
}

export async function initKasUI() {
  bindKasPanelDelegation();
  const shiftAktif = await getShiftTerbuka();

  if (!shiftAktif) {
    renderGuardShift();
    return;
  }

  await renderKas(shiftAktif);
}

function renderGuardShift() {
  const container = document.querySelector('[data-panel="kas"]');
  container.innerHTML = `
    <div style="margin:auto; max-width:440px; width:100%;">
      <div class="card text-center" style="padding:2rem;">
        <div class="badge badge-warning mb-1">Shift Belum Dibuka</div>
        <h2 style="font-size:20px; margin:8px 0 6px;">Buka Shift untuk Catat Kas</h2>
        <p class="page-subtitle" style="margin-bottom:1.25rem;">
          Kas masuk dan keluar non-penjualan selalu terikat pada shift yang sedang berjalan.
        </p>
        <button class="primary" data-action-kas="goto-shift" style="width:100%; padding:12px;">Ke Tab Shift</button>
      </div>
    </div>
  `;
}

async function renderKas(shift) {
  const cashflows = await listCashflow({ shiftId: shift.id });
  const masuk = cashflows.filter(c => c.jenis === 'masuk').reduce((sum, c) => sum + c.nominal, 0);
  const keluar = cashflows.filter(c => c.jenis === 'keluar').reduce((sum, c) => sum + c.nominal, 0);
  const kasMasuk = cashflows.filter(c => c.jenis === 'masuk' && c.tunai !== false).reduce((sum, c) => sum + c.nominal, 0);
  const kasKeluar = cashflows.filter(c => c.jenis === 'keluar' && c.tunai !== false).reduce((sum, c) => sum + c.nominal, 0);

  const container = document.querySelector('[data-panel="kas"]');
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div>
          <h2 class="page-title">Kas &amp; Pengeluaran</h2>
          <div class="page-subtitle">Catat kas masuk/keluar operasional, modal tambahan, atau prive pada shift aktif</div>
        </div>
      </div>

      <div class="page-scroll">
        <div class="kpi-grid mb-2">
          <div class="kpi-card kpi-card--accent">
            <div class="kpi-label">Shift Aktif</div>
            <div class="kpi-value" style="font-size:19px;">${escapeHtml(shift.kasir)}</div>
            <div class="kpi-sub">Modal awal ${formatRupiah(shift.modalAwal)}</div>
          </div>
          <div class="kpi-card kpi-card--ok">
            <div class="kpi-label">Kas Masuk Laci</div>
            <div class="kpi-value" style="color:var(--ok-text);">${formatRupiah(kasMasuk)}</div>
            <div class="kpi-sub">Total aktivitas ${formatRupiah(masuk)}</div>
          </div>
          <div class="kpi-card kpi-card--danger">
            <div class="kpi-label">Kas Keluar Laci</div>
            <div class="kpi-value" style="color:var(--danger);">${formatRupiah(kasKeluar)}</div>
            <div class="kpi-sub">Total aktivitas ${formatRupiah(keluar)}</div>
          </div>
        </div>

        <div class="split-aside">
          <div class="card">
            <h3 class="card-title">Catat Kas Masuk / Keluar</h3>
            <form id="form-cashflow">
              <div class="mb-1">
                <label>Jenis <span class="text-red">*</span></label>
                <select name="jenis" required id="select-jenis" style="width:100%;">
                  <option value="">-- Pilih --</option>
                  <option value="masuk">Masuk</option>
                  <option value="keluar">Keluar</option>
                </select>
              </div>
              <div class="mb-1">
                <label>Kategori <span class="text-red">*</span></label>
                <select name="kategori" required id="select-kategori" disabled style="width:100%;">
                  <option value="">-- Pilih Jenis Dulu --</option>
                </select>
              </div>
              <div class="mb-1">
                <label>Nominal (Rp) <span class="text-red">*</span></label>
                <input type="text" inputmode="numeric" name="nominal" class="num" required style="width:100%; font-size:16px; font-weight:700; text-align:right;">
              </div>
              <div class="mb-1">
                <label>Keterangan</label>
                <textarea name="keterangan" rows="2" placeholder="Misal: Beli plastik lakban / listrik" style="width:100%;"></textarea>
              </div>
              <div class="mb-2">
                <label style="display:flex; align-items:center; gap:8px; cursor:pointer; margin:0;">
                  <input type="checkbox" name="tunai" checked>
                  <span>Transaksi Tunai (memengaruhi laci kas)</span>
                </label>
              </div>
              <button type="submit" class="primary" style="width:100%; padding:11px;">Simpan Cashflow</button>
            </form>
          </div>

          <div class="card">
            <h3 class="card-title">Riwayat Cashflow Shift Ini (${cashflows.length})</h3>
            ${cashflows.length === 0 ? `
              <div class="text-center text-gray" style="padding:3rem;">Belum ada transaksi kas pada shift ini</div>
            ` : `
              <div style="max-height:500px; overflow-y:auto; display:flex; flex-direction:column; gap:8px;">
                ${cashflows.map(c => `
                  <div style="border:1px solid ${c.jenis === 'masuk' ? 'var(--ok-border)' : 'var(--danger-border)'}; border-left:4px solid ${c.jenis === 'masuk' ? 'var(--ok)' : 'var(--danger)'}; border-radius:8px; padding:11px 14px; background:${c.jenis === 'masuk' ? 'var(--ok-soft)' : 'var(--danger-soft)'};">
                    <div style="display:flex; justify-content:space-between; align-items:start; gap:10px;">
                      <div style="flex:1;">
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                          <span class="badge ${c.jenis === 'masuk' ? 'badge-success' : 'badge-danger'}">${c.jenis === 'masuk' ? 'Masuk' : 'Keluar'}</span>
                          <strong style="font-size:13.5px; color:var(--text);">${escapeHtml(KATEGORI_LABEL[c.kategori] || c.kategori)}</strong>
                          <span class="badge badge-neutral">${c.tunai !== false ? 'Tunai Laci' : 'Non-Tunai'}</span>
                        </div>
                        <div style="font-size:12px; color:var(--text-soft); margin-top:4px;">${formatWaktu(c.tanggal)}${c.keterangan ? ` · ${escapeHtml(c.keterangan)}` : ''}</div>
                      </div>
                      <div class="num" style="font-size:17px; font-weight:800; color:${c.jenis === 'masuk' ? 'var(--ok)' : 'var(--danger)'}; white-space:nowrap;">
                        ${c.jenis === 'masuk' ? '+' : '-'}${formatRupiah(c.nominal)}
                      </div>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>
        </div>
      </div>
    </div>
  `;

  const selectJenis = document.getElementById('select-jenis');
  const selectKategori = document.getElementById('select-kategori');

  selectJenis.addEventListener('change', () => {
    const jenis = selectJenis.value;
    selectKategori.disabled = !jenis;

    if (jenis) {
      const kategoriList = KATEGORI_MANUAL[jenis] || [];
      selectKategori.innerHTML = `
        <option value="">-- Pilih Kategori --</option>
        ${kategoriList.map(k => `<option value="${escapeHtml(k)}">${escapeHtml(KATEGORI_LABEL[k] || k)}</option>`).join('')}
      `;
    } else {
      selectKategori.innerHTML = '<option value="">-- Pilih Jenis Dulu --</option>';
    }
  });

  const formCashflow = document.getElementById('form-cashflow');
  bindNumericInput(formCashflow.querySelector('[name="nominal"]'));
  formCashflow.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;

    try {
      await catatCashflow({
        shiftId: shift.id,
        jenis: form.jenis.value,
        kategori: form.kategori.value,
        nominal: readNumericInput(form.nominal),
        keterangan: form.keterangan.value.trim() || null,
        tunai: form.tunai.checked
      });

      showToast('Cashflow berhasil dicatat', 'success');
      initKasUI();
    } catch (err) {
      showToast('Gagal: ' + err.message, 'error');
    }
  };

  const nominalInput = formCashflow.querySelector('[name="nominal"]');
  if (nominalInput) {
    nominalInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        formCashflow.querySelector('[name="keterangan"]')?.focus();
      }
    });
  }
}

window.initKasUI = initKasUI;
