// generate-updater-manifest.mjs — Generator latest.json untuk Tauri v2 Official Auto-Updater
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Bangun objek manifest latest.json sesuai format Tauri v2 updater plugin.
 */
export function buildUpdaterManifest({ version, tag, repo, filename, signature, notes, pubDate }) {
  const cleanVersion = String(version || '').trim().replace(/^v/, '');
  const cleanTag = String(tag || `v${cleanVersion}`).trim();
  const cleanRepo = String(repo || 'tobyagain/POS-kasir-retail').trim();
  const cleanFile = String(filename || '').trim();
  const cleanSig = String(signature || '').trim();

  if (!cleanVersion) throw new Error('version wajib diisi.');
  if (!cleanFile) throw new Error('filename installer wajib diisi.');
  if (!cleanSig) throw new Error('signature updater (.sig) wajib diisi.');

  const releaseAssetName = cleanFile.replace(/\s+/g, '.');

  return {
    version: cleanVersion,
    notes: notes ? String(notes) : `POS Retail UMKM v${cleanVersion}`,
    pub_date: pubDate ? String(pubDate) : new Date().toISOString(),
    platforms: {
      'windows-x86_64': {
        signature: cleanSig,
        url: `https://github.com/${cleanRepo}/releases/download/${encodeURIComponent(cleanTag)}/${encodeURIComponent(releaseAssetName)}`,
      },
    },
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      args[key] = next;
      i++;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const confPath = path.join(ROOT_DIR, 'src-tauri', 'tauri.conf.json');
  const conf = JSON.parse(fs.readFileSync(confPath, 'utf8'));
  const version = String(args.version || conf.version || '').trim().replace(/^v/, '');
  const tag = String(args.tag || `v${version}`).trim();
  const repo = String(args.repo || process.env.GITHUB_REPOSITORY || 'tobyagain/POS-kasir-retail').trim();
  const nsisDir = path.resolve(
    ROOT_DIR,
    String(args['nsis-dir'] || path.join('src-tauri', 'target', 'release', 'bundle', 'nsis'))
  );
  const outPath = path.resolve(
    ROOT_DIR,
    String(args.out || path.join('src-tauri', 'target', 'release', 'bundle', 'nsis', 'latest.json'))
  );

  if (!fs.existsSync(nsisDir)) {
    throw new Error(`Folder NSIS tidak ditemukan: ${nsisDir}`);
  }

  const files = fs.readdirSync(nsisDir);
  const installer = files.find((f) => /-setup\.exe$/i.test(f));
  if (!installer) {
    throw new Error(`Installer *-setup.exe tidak ditemukan di ${nsisDir}`);
  }

  const sigFile = `${installer}.sig`;
  const sigPath = path.join(nsisDir, sigFile);
  if (!fs.existsSync(sigPath)) {
    throw new Error(`File signature updater tidak ditemukan: ${sigPath}`);
  }

  const signature = fs.readFileSync(sigPath, 'utf8').trim();
  const manifest = buildUpdaterManifest({
    version,
    tag,
    repo,
    filename: installer,
    signature,
    notes: typeof args.notes === 'string' ? args.notes : undefined,
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`Updater manifest generated: ${outPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
