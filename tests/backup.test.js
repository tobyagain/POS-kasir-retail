// Test: helper murni backupService (nama file, pengingat 24 jam, deteksi dukungan folder PC)
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BACKUP_REMINDER_MS,
  buildBackupFilename,
  isBackupOverdue,
  isFileSystemAccessSupported,
} from '../src/services/backupService.js';

test('buildBackupFilename memformat tanggal lokal & label aman', () => {
  const d = new Date(2026, 11, 14, 16, 5, 0);
  assert.equal(buildBackupFilename(d), 'pos-backup-2026-12-14-1605.json');
  assert.equal(buildBackupFilename(d, 'Shift'), 'pos-backup-2026-12-14-1605-shift.json');
  assert.equal(buildBackupFilename(d, 'Tutup Shift! #1'), 'pos-backup-2026-12-14-1605-tutup-shift-1.json');
});

test('isBackupOverdue mendeteksi belum backup vs lewat 24 jam vs aman', () => {
  const now = 1_700_000_000_000;
  assert.equal(isBackupOverdue(0, now), true);
  assert.equal(isBackupOverdue(null, now), true);
  assert.equal(isBackupOverdue(now - BACKUP_REMINDER_MS + 1000, now), false);
  assert.equal(isBackupOverdue(now - BACKUP_REMINDER_MS, now), true);
  assert.equal(isBackupOverdue(now - 60_000, now), false);
});

test('isFileSystemAccessSupported mengenali API showDirectoryPicker', () => {
  assert.equal(isFileSystemAccessSupported(null), false);
  assert.equal(isFileSystemAccessSupported({}), false);
  assert.equal(isFileSystemAccessSupported({ showDirectoryPicker: () => {} }), true);
});
