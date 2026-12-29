// renderESCPOS.js — render dokumen struk ke ESC/POS byte array
// Untuk printer thermal via Bluetooth (Android, Tahap 6)

// ESC/POS commands
const ESC = 0x1B;
const GS = 0x1D;
const LF = 0x0A;
const INIT = [ESC, 0x40]; // Initialize printer
const ALIGN_LEFT = [ESC, 0x61, 0x00];
const ALIGN_CENTER = [ESC, 0x61, 0x01];
const ALIGN_RIGHT = [ESC, 0x61, 0x02];
const BOLD_ON = [ESC, 0x45, 0x01];
const BOLD_OFF = [ESC, 0x45, 0x00];
const SIZE_NORMAL = [GS, 0x21, 0x00];
const SIZE_TALL = [GS, 0x21, 0x01]; // 1x width + 2x height (muat 32 karakter penuh di 58mm)
const SIZE_LARGE = [GS, 0x21, 0x11]; // 2x width + height
const CUT_PAPER = [GS, 0x56, 0x00]; // Full cut

export function renderESCPOS(receiptDoc, width = '58', options = {}) {
  const charWidth = width === '80' ? 48 : 32;
  const shouldCut = options?.cut !== false;
  const bytes = [];

  // Initialize
  bytes.push(...INIT);

  receiptDoc.forEach(line => {
    if (line.type === 'separator') {
      bytes.push(...ALIGN_LEFT);
      bytes.push(...textToBytes('-'.repeat(charWidth)));
      bytes.push(LF);
    } else if (line.type === 'text') {
      // Align
      if (line.align === 'center') bytes.push(...ALIGN_CENTER);
      else if (line.align === 'right') bytes.push(...ALIGN_RIGHT);
      else bytes.push(...ALIGN_LEFT);

      const rawText = String(line.content ?? '');

      if (line.size === 'large') {
        const text = rawText.trim();
        const maxDoubleWidth = Math.floor(charWidth / 2); // 16 utk 58mm, 24 utk 80mm
        const useDoubleWidth = text.length <= maxDoubleWidth;
        const effectiveWidth = useDoubleWidth ? maxDoubleWidth : charWidth;

        bytes.push(...(useDoubleWidth ? SIZE_LARGE : SIZE_TALL));
        bytes.push(...BOLD_ON);

        wrapLine(text, effectiveWidth).forEach(part => {
          bytes.push(...textToBytes(part));
          bytes.push(LF);
        });

        bytes.push(...BOLD_OFF);
        bytes.push(...SIZE_NORMAL);
      } else {
        bytes.push(...SIZE_NORMAL);
        if (line.bold) bytes.push(...BOLD_ON);

        const wrapped = wrapTextWithIndent(rawText, charWidth);
        wrapped.forEach(part => {
          bytes.push(...textToBytes(part));
          bytes.push(LF);
        });

        if (line.bold) bytes.push(...BOLD_OFF);
      }
    } else if (line.type === 'row') {
      bytes.push(...ALIGN_LEFT);
      if (line.bold) bytes.push(...BOLD_ON);

      const left = String(line.left ?? '');
      const right = String(line.right ?? '');
      let row;
      if (left.length + right.length + 1 > charWidth) {
        if (right.length >= charWidth) {
          row = right.slice(0, charWidth);
        } else {
          const maxLeft = Math.max(0, charWidth - right.length - 1);
          const safeLeft = maxLeft >= 4 ? truncate(left, maxLeft) : left.slice(0, maxLeft);
          row = safeLeft + ' '.repeat(Math.max(1, charWidth - safeLeft.length - right.length)) + right;
        }
      } else {
        row = left + ' '.repeat(Math.max(1, charWidth - left.length - right.length)) + right;
      }

      bytes.push(...textToBytes(row));
      bytes.push(LF);

      if (line.bold) bytes.push(...BOLD_OFF);
    } else if (line.type === 'item') {
      // Item nama
      bytes.push(...ALIGN_LEFT);
      bytes.push(...BOLD_ON);
      bytes.push(...textToBytes(truncate(line.nama, charWidth)));
      bytes.push(LF);
      bytes.push(...BOLD_OFF);

      // Qty x harga = subtotal
      const qtyLine = `  ${line.qty} x ${formatRupiah(line.harga)}`;
      const subtotal = formatRupiah(line.subtotal);
      const spaceCount = charWidth - qtyLine.length - subtotal.length;
      const row = qtyLine + ' '.repeat(Math.max(0, spaceCount)) + subtotal;

      bytes.push(...textToBytes(row));
      bytes.push(LF);
    }
  });

  // Feed & cut paper (opsional; default true demi kompatibilitas printer auto-cutter)
  bytes.push(LF, LF, LF);
  if (shouldCut) {
    bytes.push(...CUT_PAPER);
  }

  return new Uint8Array(bytes);
}

/**
 * Sanitasi / transliterasi karakter non-ASCII umum agar printer thermal tidak mencetak mojibake.
 */
export function sanitizeEscposText(str) {
  return String(str ?? '')
    .replace(/\u00A0/g, ' ')       // NBSP
    .replace(/[·•∙]/g, '.')        // middle dot / bullet
    .replace(/[—–−]/g, '-')        // em/en dash & minus sign
    .replace(/…/g, '...')          // ellipsis
    .replace(/×/g, 'x')            // multiplication sign
    .replace(/[‘’`´]/g, "'")       // curly single quotes
    .replace(/[“”]/g, '"')         // curly double quotes
    .replace(/[→⇒]/g, '->')        // arrow right
    .replace(/[←⇐]/g, '<-')        // arrow left
    .replace(/\bRp\s*(?=\d)/g, 'Rp ') // rapikan spasi Rp hanya bila diikuti angka
    .replace(/[^\x0A\x0D\x20-\x7E]/g, ''); // hapus non-ASCII tersisa agar aman di CP437
}

// Helper: string → byte array (ASCII aman CP437)
function textToBytes(str) {
  const clean = sanitizeEscposText(str);
  const out = new Array(clean.length);
  for (let i = 0; i < clean.length; i++) {
    out[i] = clean.charCodeAt(i);
  }
  return out;
}

function formatRupiah(n) {
  return 'Rp ' + n.toLocaleString('id-ID');
}

function wrapLine(text, maxWidth) {
  const limit = Math.max(1, Number(maxWidth) || 32);
  const paragraphs = String(text ?? '').split(/\r?\n/);
  const result = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      result.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';

    for (const word of words) {
      if (!current) {
        if (word.length <= limit) {
          current = word;
        } else {
          for (let i = 0; i < word.length; i += limit) {
            result.push(word.slice(i, i + limit));
          }
        }
      } else if (current.length + 1 + word.length <= limit) {
        current += ' ' + word;
      } else {
        result.push(current);
        if (word.length <= limit) {
          current = word;
        } else {
          for (let i = 0; i < word.length; i += limit) {
            result.push(word.slice(i, i + limit));
          }
          current = '';
        }
      }
    }

    if (current) result.push(current);
  }

  return result.length > 0 ? result : [''];
}

function wrapTextWithIndent(rawText, maxWidth) {
  const lines = String(rawText ?? '').split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const indent = line.startsWith('  ') ? '  ' : '';
    const innerWidth = Math.max(1, maxWidth - indent.length);
    const wrapped = wrapLine(line, innerWidth);
    for (const part of wrapped) {
      out.push(indent + part);
    }
  }
  return out;
}

function truncate(str, maxLen) {
  return str.length > maxLen ? str.slice(0, maxLen - 3) + '...' : str;
}
