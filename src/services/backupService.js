// backupService — auto-backup tutup shift, simpan langsung ke folder PC, & pengingat 24 jam
import { getByKey, put } from '../data/db.js';
import { exportDatabase } from './reportService.js';

export const BACKUP_REMINDER_MS = 24 * 60 * 60 * 1000;

export function buildBackupFilename(date = new Date(), label = '') {
  const d = date instanceof Date ? date : new Date(date);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const cleanLabel = String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  const suffix = cleanLabel ? `-${cleanLabel}` : '';
  return `pos-backup-${yyyy}-${mm}-${dd}-${hh}${min}${suffix}.json`;
}

export function isBackupOverdue(backupTerakhir, now = Date.now(), thresholdMs = BACKUP_REMINDER_MS) {
  const ts = Number(backupTerakhir);
  if (!Number.isFinite(ts) || ts <= 0) return true;
  return (now - ts) >= thresholdMs;
}

export function isFileSystemAccessSupported(win = typeof window !== 'undefined' ? window : null) {
  return Boolean(win && typeof win.showDirectoryPicker === 'function');
}

export async function getBackupStatus() {
  const [autoRec, lastRec, handleRec] = await Promise.all([
    getByKey('meta', 'autoBackupOnShiftClose'),
    getByKey('meta', 'backupTerakhir'),
    getByKey('meta', 'backupDirHandle'),
  ]);
  const autoBackupOnShiftClose = autoRec ? Boolean(autoRec.value) : true;
  const backupTerakhir = Number(lastRec?.value) || 0;
  const handle = handleRec?.value || null;
  const hasFolder = Boolean(handle && typeof handle.getFileHandle === 'function');
  return {
    autoBackupOnShiftClose,
    backupTerakhir,
    overdue: isBackupOverdue(backupTerakhir),
    hasFolder,
    folderName: hasFolder ? String(handle.name || '') : '',
    fsSupported: isFileSystemAccessSupported(),
  };
}

export async function setAutoBackupOnShiftClose(enabled) {
  await put('meta', { key: 'autoBackupOnShiftClose', value: Boolean(enabled) });
}

export async function pickBackupFolder() {
  if (!isFileSystemAccessSupported()) {
    throw new Error('Browser tidak mendukung pilih folder langsung. Gunakan Chrome atau Edge di PC.');
  }
  const handle = await window.showDirectoryPicker({
    id: 'pos-retail-backup',
    mode: 'readwrite',
  });
  await put('meta', { key: 'backupDirHandle', value: handle });
  return { folderName: String(handle.name || '') };
}

export async function clearBackupFolder() {
  await put('meta', { key: 'backupDirHandle', value: null });
}

function triggerJsonDownload(json, filename) {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function performBackup({ label = '', preferFolder = true } = {}) {
  const backup = await exportDatabase();
  const json = JSON.stringify(backup, null, 2);
  const filename = buildBackupFilename(new Date(), label);

  if (preferFolder) {
    const handle = (await getByKey('meta', 'backupDirHandle'))?.value;
    if (handle && typeof handle.getFileHandle === 'function') {
      try {
        let perm = typeof handle.queryPermission === 'function'
          ? await handle.queryPermission({ mode: 'readwrite' })
          : 'granted';
        if (perm === 'prompt' && typeof handle.requestPermission === 'function') {
          perm = await handle.requestPermission({ mode: 'readwrite' });
        }
        if (perm === 'granted') {
          const fh = await handle.getFileHandle(filename, { create: true });
          const writable = await fh.createWritable();
          await writable.write(json);
          await writable.close();
          const timestamp = Date.now();
          await put('meta', { key: 'backupTerakhir', value: timestamp });
          return { method: 'folder', folderName: String(handle.name || ''), filename, timestamp };
        }
      } catch (err) {
        console.warn('Gagal tulis ke folder backup, fallback ke download:', err);
      }
    }
  }

  triggerJsonDownload(json, filename);
  const timestamp = Date.now();
  await put('meta', { key: 'backupTerakhir', value: timestamp });
  return { method: 'download', folderName: '', filename, timestamp };
}
