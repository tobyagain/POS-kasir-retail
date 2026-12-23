// prepare-tauri-dist.mjs — Siapkan bundle runtime web bersih untuk Tauri v2 (tanpa bundler berat)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist-tauri');

const RUNTIME_FILES = [
  'index.html',
  'manifest.json',
  'sw.js',
  'icon-192.png',
  'icon-512.png',
];

const RUNTIME_DIRS = [
  'src',
];

function copyDirFiltered(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    // Abaikan dotfiles & file backup/temporary jika ada
    if (entry.name.startsWith('.') || entry.name.endsWith('.tmp') || entry.name.endsWith('.bak')) {
      continue;
    }
    // Abaikan dokumentasi Markdown (mis. src/core/README.md)
    if (entry.name.toLowerCase().endsWith('.md')) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function countFiles(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countFiles(full);
    else if (entry.isFile()) count += 1;
  }
  return count;
}

function main() {
  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(DIST_DIR, { recursive: true });

  for (const file of RUNTIME_FILES) {
    const src = path.join(ROOT_DIR, file);
    if (!fs.existsSync(src)) {
      throw new Error(`File runtime wajib tidak ditemukan: ${file}`);
    }
    fs.copyFileSync(src, path.join(DIST_DIR, file));
  }

  for (const dir of RUNTIME_DIRS) {
    const src = path.join(ROOT_DIR, dir);
    if (!fs.existsSync(src)) {
      throw new Error(`Folder runtime wajib tidak ditemukan: ${dir}`);
    }
    copyDirFiltered(src, path.join(DIST_DIR, dir));
  }

  const totalFiles = countFiles(DIST_DIR);
  console.log(`[prepare-tauri-dist] Selesai menyalin ${totalFiles} file runtime ke ${path.relative(ROOT_DIR, DIST_DIR)}/`);
}

main();
