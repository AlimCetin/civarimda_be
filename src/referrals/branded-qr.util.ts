import * as QRCode from 'qrcode';

export interface BrandedQrOptions {
  /** SVG width/height attribute in pixels (optional; viewBox is always module-aligned). */
  size?: number;
  /** Quiet-zone margin in QR modules. Defaults to 2. */
  margin?: number;
  /** Center label text. Defaults to 'Civarımda'. */
  label?: string;
  /** Dark module & label color. Defaults to '#0b1b32'. */
  color?: string;
  /** Background color. Defaults to '#ffffff'. */
  backgroundColor?: string;
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates a print-ready, grid-aligned vector SVG QR code matching the Civarımda
 * investor deck style:
 * - Level-H error correction (up to 30% redundancy)
 * - Exact integer module center cutout (zero half-cut modules)
 * - Sharp square finder patterns, subtly rounded data modules
 * - Seamless centered brand label on clean white background (no border/shadow)
 */
export function buildBrandedQrSvg(
  content: string,
  options: BrandedQrOptions = {},
): string {
  const margin = options.margin ?? 2;
  const color = options.color ?? '#0b1b32';
  const backgroundColor = options.backgroundColor ?? '#ffffff';
  const label = options.label ?? 'Civarımda';

  const qr = QRCode.create(content, { errorCorrectionLevel: 'H' });
  const n = qr.modules.size;
  const data = qr.modules.data;
  const total = n + margin * 2;
  const mid = Math.floor(n / 2);

  // Integer module cutout: always 5 rows tall, width clamped safely inside finder patterns
  const cutoutHalfH = 2; // 5 rows total
  const desiredHalfW = 7; // 15 cols total (matches 29x29 deck QR)
  const maxSafeHalfW = Math.max(4, mid - 8);
  const cutoutHalfW = Math.min(desiredHalfW, maxSafeHalfW);

  const rMin = mid - cutoutHalfH;
  const rMax = mid + cutoutHalfH;
  const cMin = mid - cutoutHalfW;
  const cMax = mid + cutoutHalfW;

  const rects: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!data[r * n + c]) continue;
      if (label && r >= rMin && r <= rMax && c >= cMin && c <= cMax) continue;

      const isFinder =
        (r < 7 && c < 7) ||
        (r < 7 && c >= n - 7) ||
        (r >= n - 7 && c < 7);
      const rx = isFinder ? 0 : 0.22;
      rects.push(
        `<rect x="${c + margin}" y="${r + margin}" width="1.02" height="1.02" rx="${rx}" fill="${escapeXml(color)}"/>`,
      );
    }
  }

  const sizeAttr = options.size
    ? ` width="${options.size}" height="${options.size}"`
    : '';

  let labelElement = '';
  if (label) {
    const textX = margin + (cMin + cMax + 1) / 2;
    const textY = margin + (rMin + rMax + 1) / 2 + 1.05;
    labelElement = `\n  <text x="${textX}" y="${textY}" text-anchor="middle" font-family="'Bahnschrift', 'Century Gothic', 'Trebuchet MS', sans-serif" font-size="2.95" font-weight="700" letter-spacing="0.06" fill="${escapeXml(color)}">${escapeXml(label)}</text>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}"${sizeAttr} shape-rendering="geometricPrecision">
  <rect width="${total}" height="${total}" fill="${escapeXml(backgroundColor)}"/>
  ${rects.join('')}${labelElement}
</svg>`;
}
