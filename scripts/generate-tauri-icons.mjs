// generate-tauri-icons.mjs — Generate icon RGBA PNG & multi-size ICO untuk Tauri v2 tanpa dependency eksternal
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const ICONS_DIR = path.join(ROOT_DIR, 'src-tauri', 'icons');
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Tabel CRC32 standar PNG
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToRgba(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('File bukan PNG valid');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      const interlace = data[12];
      if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
        throw new Error(`Format PNG tidak didukung (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`);
      }
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const raw = Buffer.alloc(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[inPos++];
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const val = inflated[inPos++];
      const a = x >= bpp ? raw[rowStart + x - bpp] : 0;
      const b = y > 0 ? raw[prevRowStart + x] : 0;
      const c = (y > 0 && x >= bpp) ? raw[prevRowStart + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else if (filter !== 0) throw new Error(`Filter PNG tidak dikenal: ${filter}`);
      raw[rowStart + x] = recon;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(raw);
  } else {
    for (let i = 0, j = 0; i < width * height; i++, j += 3) {
      rgba[i * 4] = raw[j];
      rgba[i * 4 + 1] = raw[j + 1];
      rgba[i * 4 + 2] = raw[j + 2];
      rgba[i * 4 + 3] = 255;
    }
  }

  return { width, height, rgba };
}

function resizeRgba(src, dstSize) {
  const dst = new Uint8Array(dstSize * dstSize * 4);
  const scaleX = src.width / dstSize;
  const scaleY = src.height / dstSize;

  for (let y = 0; y < dstSize; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < dstSize; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.ceil((x + 1) * scaleX)));
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const idx = (sy * src.width + sx) * 4;
          r += src.rgba[idx];
          g += src.rgba[idx + 1];
          b += src.rgba[idx + 2];
          a += src.rgba[idx + 3];
          count++;
        }
      }
      const di = (y * dstSize + x) * 4;
      dst[di] = Math.round(r / count);
      dst[di + 1] = Math.round(g / count);
      dst[di + 2] = Math.round(b / count);
      dst[di + 3] = Math.round(a / count);
    }
  }

  return { width: dstSize, height: dstSize, rgba: dst };
}

function encodeRgbaToPng(img) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = img.width * 4;
  const raw = Buffer.alloc(img.height * (stride + 1));
  for (let y = 0; y < img.height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    const srcOffset = y * stride;
    raw.set(img.rgba.subarray(srcOffset, srcOffset + stride), y * (stride + 1) + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIcoFromPngs(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;

  for (const entry of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir[2] = 0; // color palette count
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bit count (RGBA)
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += entry.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map(e => e.png)]);
}

function main() {
  fs.mkdirSync(ICONS_DIR, { recursive: true });
  const src512 = decodePngToRgba(fs.readFileSync(path.join(ROOT_DIR, 'icon-512.png')));

  const img32 = resizeRgba(src512, 32);
  const img128 = resizeRgba(src512, 128);
  const img256 = resizeRgba(src512, 256);

  const png32 = encodeRgbaToPng(img32);
  const png128 = encodeRgbaToPng(img128);
  const png256 = encodeRgbaToPng(img256);
  const png512 = encodeRgbaToPng(src512);

  fs.writeFileSync(path.join(ICONS_DIR, '32x32.png'), png32);
  fs.writeFileSync(path.join(ICONS_DIR, '128x128.png'), png128);
  fs.writeFileSync(path.join(ICONS_DIR, '128x128@2x.png'), png256);
  fs.writeFileSync(path.join(ICONS_DIR, 'icon.png'), png512);

  const ico = buildIcoFromPngs([
    { size: 32, png: png32 },
    { size: 128, png: png128 },
    { size: 256, png: png256 },
  ]);
  fs.writeFileSync(path.join(ICONS_DIR, 'icon.ico'), ico);

  console.log('[generate-tauri-icons] Berhasil generate icons di src-tauri/icons/:', {
    '32x32.png': png32.length,
    '128x128.png': png128.length,
    '128x128@2x.png': png256.length,
    'icon.png': png512.length,
    'icon.ico': ico.length,
  });
}

main();
