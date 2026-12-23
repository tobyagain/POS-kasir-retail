// Unit test untuk Desktop Bridge (Tauri v2) & validasi konfigurasi build Windows
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isDesktopApp,
  concatEscposBytes,
  listWindowsPrinters,
  getDefaultDesktopBackupDir,
  pickDesktopBackupFolder,
  getDesktopAppVersion,
  checkDesktopUpdate,
  openExternalUrl,
} from '../src/services/desktopBridge.js';
import { buildUpdaterManifest } from '../scripts/generate-updater-manifest.mjs';
import { renderESCPOS } from '../src/print/renderESCPOS.js';
import { openDrawer } from '../src/print/drawer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

describe('desktopBridge (non-Tauri / browser / Node fallback)', () => {
  it('isDesktopApp() returns false outside Tauri runtime', () => {
    assert.equal(isDesktopApp(), false);
  });

  it('listWindowsPrinters() safely returns [] outside desktop app', async () => {
    const printers = await listWindowsPrinters();
    assert.deepEqual(printers, []);
  });

  it('getDefaultDesktopBackupDir() returns empty string outside desktop app', async () => {
    assert.equal(await getDefaultDesktopBackupDir(), '');
  });

  it('pickDesktopBackupFolder() returns null outside desktop app', async () => {
    assert.equal(await pickDesktopBackupFolder(), null);
  });

  it('getDesktopAppVersion() returns empty string and checkDesktopUpdate() returns null outside desktop app', async () => {
    assert.equal(await getDesktopAppVersion(), '');
    assert.equal(await checkDesktopUpdate(), null);
  });

  it('openExternalUrl() is exported and rejects non-wa.me URLs', async () => {
    assert.equal(typeof openExternalUrl, 'function');
    await assert.rejects(() => openExternalUrl('https://evil.example/'), /wa\.me/);
    await assert.rejects(() => openExternalUrl('javascript:alert(1)'), /wa\.me/);
    await assert.rejects(() => openExternalUrl(''), /wa\.me/);
  });

  it('concatEscposBytes merges receipt bytes and openDrawer command accurately', () => {
    const doc = [
      { type: 'text', align: 'center', bold: true, content: 'TOKO TEST' },
      { type: 'separator' },
      { type: 'row', left: 'Total', right: 'Rp 10.000' },
    ];
    const receipt = renderESCPOS(doc, '58');
    const drawer = openDrawer(0);
    const merged = concatEscposBytes(null, receipt, undefined, drawer, []);

    assert.ok(merged instanceof Uint8Array);
    assert.equal(merged.length, receipt.length + drawer.length);
    assert.deepEqual(merged.subarray(0, receipt.length), receipt);
    assert.deepEqual(merged.subarray(receipt.length), drawer);
    // Pastikan perintah laci ESC p 0 25 250 berada di ujung byte array
    assert.deepEqual(Array.from(merged.subarray(-5)), [0x1b, 0x70, 0x00, 25, 250]);
  });

  it('concatEscposBytes supports plain number arrays and ArrayBuffer', () => {
    const ab = new Uint8Array([0x1d, 0x56]).buffer;
    const merged = concatEscposBytes([0x1b, 0x40], ab);
    assert.deepEqual(Array.from(merged), [0x1b, 0x40, 0x1d, 0x56]);
  });
});

describe('Tauri v2 configuration & icons integrity', () => {
  it('tauri.conf.json is valid and configured for vanilla frontend + NSIS', () => {
    const confPath = path.join(ROOT_DIR, 'src-tauri', 'tauri.conf.json');
    const conf = JSON.parse(fs.readFileSync(confPath, 'utf8'));

    assert.equal(conf.$schema, 'https://schema.tauri.app/config/2');
    assert.equal(conf.productName, 'POS Retail UMKM');
    assert.equal(conf.version, '1.1.1');
    assert.equal(conf.identifier, 'id.umkm.posretail');
    assert.equal(conf.build.beforeBuildCommand, 'node scripts/prepare-tauri-dist.mjs');
    assert.equal(conf.build.frontendDist, '../dist-tauri');
    assert.equal(conf.app.withGlobalTauri, true);
    assert.ok(
      typeof conf.app?.security?.csp === 'string' && conf.app.security.csp.includes("default-src 'self'"),
      'WebView2 CSP must be configured'
    );
    assert.equal(conf.bundle.active, true);
    assert.deepEqual(conf.bundle.targets, ['nsis']);
    assert.ok(conf.plugins?.updater?.pubkey && conf.plugins.updater.pubkey.length > 20, 'Updater pubkey must be configured');
    assert.ok(
      conf.plugins.updater.endpoints?.some((u) => u.includes('tobyagain/POS-kasir-retail/releases/latest/download/latest.json')),
      'Updater endpoint must point to GitHub Releases latest.json'
    );

    for (const relIcon of conf.bundle.icon) {
      const iconPath = path.join(ROOT_DIR, 'src-tauri', relIcon);
      assert.ok(fs.existsSync(iconPath), `Missing icon file: ${relIcon}`);
      assert.ok(fs.statSync(iconPath).size > 0, `Empty icon file: ${relIcon}`);
    }
  });

  it('src-tauri/src/lib.rs defines and registers open_external_url safely without cmd.exe', () => {
    const libRs = fs.readFileSync(path.join(ROOT_DIR, 'src-tauri', 'src', 'lib.rs'), 'utf8');
    assert.ok(libRs.includes('fn open_external_url('), 'open_external_url command must exist');
    assert.ok(libRs.includes('ShellExecuteW'), 'open_external_url should use ShellExecuteW on Windows');
    assert.ok(libRs.includes('trimmed.starts_with("https://wa.me/")'), 'open_external_url must enforce wa.me allowlist');
    assert.ok(!libRs.includes('cmd.exe'), 'open_external_url must not invoke cmd.exe');
    const handlerMatch = libRs.match(/tauri::generate_handler!\[([\s\S]*?)\]/);
    assert.ok(handlerMatch && handlerMatch[1].includes('open_external_url'), 'open_external_url must be registered in generate_handler!');
  });

  it('prepare-tauri-dist.mjs excludes Markdown docs from runtime bundle', () => {
    const script = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'prepare-tauri-dist.mjs'), 'utf8');
    assert.ok(/toLowerCase\(\)\.endsWith\('\.md'\)/.test(script), 'copyDirFiltered must skip .md files');
  });

  it('capabilities/default.json grants core:default and dialog:default to main window', () => {
    const capPath = path.join(ROOT_DIR, 'src-tauri', 'capabilities', 'default.json');
    const cap = JSON.parse(fs.readFileSync(capPath, 'utf8'));

    assert.deepEqual(cap.windows, ['main']);
    assert.ok(cap.permissions.includes('core:default'));
    assert.ok(cap.permissions.includes('dialog:default'));
    assert.ok(cap.permissions.includes('updater:default'));
  });

  it('buildUpdaterManifest generates valid Tauri v2 latest.json structure', () => {
    const manifest = buildUpdaterManifest({
      version: 'v1.0.1',
      tag: 'v1.0.1',
      repo: 'tobyagain/POS-kasir-retail',
      filename: 'POS Retail UMKM_1.0.1_x64-setup.exe',
      signature: 'dW50cnVzdGVkLXNpZw==\n',
      pubDate: '2026-12-23T06:00:00Z',
    });

    assert.equal(manifest.version, '1.0.1');
    assert.equal(manifest.pub_date, '2026-12-23T06:00:00Z');
    assert.equal(manifest.platforms['windows-x86_64'].signature, 'dW50cnVzdGVkLXNpZw==');
    assert.equal(
      manifest.platforms['windows-x86_64'].url,
      'https://github.com/tobyagain/POS-kasir-retail/releases/download/v1.0.1/POS.Retail.UMKM_1.0.1_x64-setup.exe'
    );
  });

  it('icon.ico has valid ICO header (00 00 01 00) and PNG icons have valid PNG signature', () => {
    const iconsDir = path.join(ROOT_DIR, 'src-tauri', 'icons');
    const icoBuf = fs.readFileSync(path.join(iconsDir, 'icon.ico'));
    assert.deepEqual(Array.from(icoBuf.subarray(0, 4)), [0x00, 0x00, 0x01, 0x00]);
    assert.ok(icoBuf.readUInt16LE(4) >= 1, 'ICO must embed at least one image');

    const pngSig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (const file of ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.png']) {
      const pngBuf = fs.readFileSync(path.join(iconsDir, file));
      assert.deepEqual(Array.from(pngBuf.subarray(0, 8)), pngSig, `Invalid PNG header: ${file}`);
      assert.equal(pngBuf[25], 6, `PNG should be RGBA (colorType 6): ${file}`);
    }
  });
});

describe('PWA offline cache completeness (sw.js)', () => {
  it('every JS file under src/ is registered in sw.js ASSETS', () => {
    const swText = fs.readFileSync(path.join(ROOT_DIR, 'sw.js'), 'utf8');
    const srcFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) {
          srcFiles.push(path.relative(ROOT_DIR, full).replace(/\\/g, '/'));
        }
      }
    };
    walk(path.join(ROOT_DIR, 'src'));

    const missing = srcFiles.filter((rel) => !swText.includes(`\${BASE}${rel}`));
    assert.deepEqual(missing, [], `Missing from sw.js ASSETS: ${missing.join(', ')}`);
  });
});
