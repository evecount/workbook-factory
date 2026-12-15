// A tiny, dependency-free PDF writer.
//
// Just enough PDF for a beautiful printed workbook: A4 pages, the Helvetica
// family (built into every PDF reader, so nothing to embed), coloured shapes,
// ruled lines, and text that is measured with real Helvetica metrics before it
// is placed, so wrapping never overflows.
//
// Coordinates in this file's public API are top-left origin, in points, the
// way a person lays out a page. Conversion to PDF's bottom-left origin happens
// at the last moment, inside each drawing call.
//
// Output is deterministic: no timestamps, no random ids, uncompressed content
// streams. The same input always produces the same bytes.

export const A4 = { width: 595.28, height: 841.89 };

// ---------------------------------------------------------------------------
// WinAnsi sanitising
// ---------------------------------------------------------------------------

// Characters people actually type that WinAnsi can represent, mapped to their
// WinAnsi byte. Everything else outside Latin-1 is either transliterated
// (accents stripped) or dropped, never emitted raw.
const WINANSI_MAP = new Map([
  ['\u2018', '\x91'], ['\u2019', '\x92'], // single quotes
  ['\u201C', '\x93'], ['\u201D', '\x94'], // double quotes
  ['\u2022', '\x95'],                     // bullet
  ['\u2013', '\x96'], ['\u2014', '\x97'], // en / em dash
  ['\u2026', '\x85'],                     // ellipsis
  ['\u20AC', '\x80'],                     // euro
  ['\u2122', '\x99'],                     // trademark
  ['\u2192', '->'], ['\u2713', 'x'], ['\u2714', 'x'],
  ['\u00A0', ' '], ['\u2011', '-'], ['\u2212', '-'],
]);

/**
 * Make any string safe to print in a WinAnsi-encoded PDF font.
 * Control characters go, smart punctuation is kept as its WinAnsi byte,
 * Latin-1 accents survive, other scripts are transliterated where Unicode
 * decomposition allows and dropped where it does not.
 */
// Bytes in the C1 range that WinAnsi actually uses (our own mapped
// punctuation). Allowing them through makes sanitising idempotent, which
// matters because text is sanitised once when measured and again when drawn.
const WINANSI_HIGH_BYTES = new Set([0x80, 0x85, 0x91, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x99]);

export function sanitiseWinAnsi(value) {
  let out = '';
  for (const ch of String(value ?? '')) {
    const code = ch.codePointAt(0);
    if (WINANSI_MAP.has(ch)) { out += WINANSI_MAP.get(ch); continue; }
    if (code === 0x09 || code === 0x0a || code === 0x0d) { out += ' '; continue; }
    if (WINANSI_HIGH_BYTES.has(code)) { out += ch; continue; }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    if (code <= 0xff) { out += ch; continue; }
    // Try to keep the letter and lose only the decoration (e.g. ā -> a).
    const stripped = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    for (const c of stripped) {
      const cc = c.codePointAt(0);
      if (cc >= 0x20 && cc <= 0xff && !(cc >= 0x7f && cc <= 0x9f)) out += c;
    }
  }
  return out;
}
export const sanitizeWinAnsi = sanitiseWinAnsi;

// ---------------------------------------------------------------------------
// Helvetica metrics (Adobe AFM widths, units of 1/1000 em), ASCII 32..126
// ---------------------------------------------------------------------------

const HELVETICA = [
  278, 278, 278, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 722, 611, 611, 500, 389, 280, 389, 584,
];

// Widths for the WinAnsi bytes we emit above ASCII.
const EXTRA_WIDTHS = {
  0x80: 556, 0x85: 1000, 0x91: 222, 0x92: 222, 0x93: 333, 0x94: 333,
  0x95: 350, 0x96: 556, 0x97: 1000, 0x99: 1000,
  0xa3: 556, 0xa9: 737, 0xae: 737, 0xb0: 400, 0xb7: 278, 0xd7: 584, 0xf7: 584,
};

export const FONTS = {
  regular: { id: 'F1', base: 'Helvetica', widths: HELVETICA },
  bold: { id: 'F2', base: 'Helvetica-Bold', widths: HELVETICA_BOLD },
  oblique: { id: 'F3', base: 'Helvetica-Oblique', widths: HELVETICA },
  boldOblique: { id: 'F4', base: 'Helvetica-BoldOblique', widths: HELVETICA_BOLD },
};

function charWidth(ch, widths) {
  const code = ch.charCodeAt(0);
  if (code >= 32 && code <= 126) return widths[code - 32];
  if (EXTRA_WIDTHS[code]) return EXTRA_WIDTHS[code];
  // Accented Latin-1 letters are as wide as their base letter in Helvetica.
  const base = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')[0];
  if (base && base !== ch) return charWidth(base, widths);
  if (code === 0xe6 || code === 0xc6) return 1000; // æ Æ
  if (code === 0xdf) return 611;                    // ß
  if (code === 0xf8 || code === 0xd8) return 611;  // ø Ø
  return 556;
}

/** Width in points of a (sanitised) string at a given font and size. */
export function textWidth(text, { font = 'regular', size = 11, letterSpacing = 0 } = {}) {
  const { widths } = FONTS[font] ?? FONTS.regular;
  const clean = sanitiseWinAnsi(text);
  let units = 0;
  for (const ch of clean) units += charWidth(ch, widths);
  return (units / 1000) * size + letterSpacing * clean.length;
}

/**
 * Greedy word wrap measured with real font metrics. A single word longer
 * than the line is broken by character, so no returned line can overflow
 * `maxWidth`. Returns an array of sanitised lines.
 */
export function wrapText(text, maxWidth, options = {}) {
  const words = sanitiseWinAnsi(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let line = '';

  const breakLongWord = (word) => {
    let rest = word;
    while (textWidth(rest, options) > maxWidth && rest.length > 1) {
      let cut = rest.length - 1;
      while (cut > 1 && textWidth(rest.slice(0, cut), options) > maxWidth) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    return rest;
  };

  for (let word of words) {
    if (textWidth(word, options) > maxWidth) {
      if (line) { lines.push(line); line = ''; }
      word = breakLongWord(word);
      if (!word) continue;
    }
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, options) <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// ---------------------------------------------------------------------------
// Page drawing
// ---------------------------------------------------------------------------

const num = (n) => {
  const s = Number(n).toFixed(2);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
};
const rgb = ([r, g, b]) => `${num(r)} ${num(g)} ${num(b)}`;
const escapePdfString = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export class PdfPage {
  constructor(width = A4.width, height = A4.height) {
    this.width = width;
    this.height = height;
    this.ops = [];
  }

  // Top-left y -> PDF y.
  #y(y) { return this.height - y; }

  raw(op) { this.ops.push(op); return this; }

  rect(x, y, w, h, { fill = null, stroke = null, lineWidth = 1 } = {}) {
    if (fill) this.ops.push(`${rgb(fill)} rg`);
    if (stroke) this.ops.push(`${rgb(stroke)} RG ${num(lineWidth)} w`);
    const paint = fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.ops.push(`${num(x)} ${num(this.#y(y + h))} ${num(w)} ${num(h)} re ${paint}`);
    return this;
  }

  roundedRect(x, y, w, h, r, { fill = null, stroke = null, lineWidth = 1 } = {}) {
    const radius = Math.min(r, w / 2, h / 2);
    const k = radius * 0.5523;
    const top = this.#y(y);
    const bottom = this.#y(y + h);
    if (fill) this.ops.push(`${rgb(fill)} rg`);
    if (stroke) this.ops.push(`${rgb(stroke)} RG ${num(lineWidth)} w`);
    this.ops.push(
      `${num(x + radius)} ${num(top)} m`,
      `${num(x + w - radius)} ${num(top)} l`,
      `${num(x + w - radius + k)} ${num(top)} ${num(x + w)} ${num(top - radius + k)} ${num(x + w)} ${num(top - radius)} c`,
      `${num(x + w)} ${num(bottom + radius)} l`,
      `${num(x + w)} ${num(bottom + radius - k)} ${num(x + w - radius + k)} ${num(bottom)} ${num(x + w - radius)} ${num(bottom)} c`,
      `${num(x + radius)} ${num(bottom)} l`,
      `${num(x + radius - k)} ${num(bottom)} ${num(x)} ${num(bottom + radius - k)} ${num(x)} ${num(bottom + radius)} c`,
      `${num(x)} ${num(top - radius)} l`,
      `${num(x)} ${num(top - radius + k)} ${num(x + radius - k)} ${num(top)} ${num(x + radius)} ${num(top)} c`,
      fill && stroke ? 'B' : fill ? 'f' : 'S',
    );
    return this;
  }

  line(x1, y1, x2, y2, { stroke = [0, 0, 0], lineWidth = 1, dash = null } = {}) {
    this.ops.push(`${rgb(stroke)} RG ${num(lineWidth)} w`);
    if (dash) this.ops.push(`[${dash.map(num).join(' ')}] 0 d`);
    this.ops.push(`${num(x1)} ${num(this.#y(y1))} m ${num(x2)} ${num(this.#y(y2))} l S`);
    if (dash) this.ops.push('[] 0 d');
    return this;
  }

  circle(cx, cy, r, { fill = null, stroke = null, lineWidth = 1 } = {}) {
    const k = r * 0.5523;
    const c = this.#y(cy);
    if (fill) this.ops.push(`${rgb(fill)} rg`);
    if (stroke) this.ops.push(`${rgb(stroke)} RG ${num(lineWidth)} w`);
    this.ops.push(
      `${num(cx + r)} ${num(c)} m`,
      `${num(cx + r)} ${num(c + k)} ${num(cx + k)} ${num(c + r)} ${num(cx)} ${num(c + r)} c`,
      `${num(cx - k)} ${num(c + r)} ${num(cx - r)} ${num(c + k)} ${num(cx - r)} ${num(c)} c`,
      `${num(cx - r)} ${num(c - k)} ${num(cx - k)} ${num(c - r)} ${num(cx)} ${num(c - r)} c`,
      `${num(cx + k)} ${num(c - r)} ${num(cx + r)} ${num(c - k)} ${num(cx + r)} ${num(c)} c`,
      fill && stroke ? 'B' : fill ? 'f' : 'S',
    );
    return this;
  }

  /** One line of text. `y` is the baseline, measured from the top. */
  text(str, x, y, { font = 'regular', size = 11, color = [0, 0, 0], letterSpacing = 0, align = 'left' } = {}) {
    const clean = sanitiseWinAnsi(str);
    if (!clean) return this;
    let startX = x;
    if (align !== 'left') {
      const w = textWidth(clean, { font, size, letterSpacing });
      startX = align === 'center' ? x - w / 2 : x - w;
    }
    const fontId = (FONTS[font] ?? FONTS.regular).id;
    this.ops.push(
      `BT /${fontId} ${num(size)} Tf ${rgb(color)} rg ${num(letterSpacing)} Tc ` +
      `${num(startX)} ${num(this.#y(y))} Td (${escapePdfString(clean)}) Tj ET`,
    );
    return this;
  }

  /**
   * Wrapped paragraph. `y` is the first baseline. Returns the baseline
   * position one line-height past the last line, ready for the next block.
   */
  paragraph(str, x, y, maxWidth, { lineHeight = null, ...style } = {}) {
    const size = style.size ?? 11;
    const leading = lineHeight ?? size * 1.45;
    const lines = wrapText(str, maxWidth, style);
    lines.forEach((line, i) => this.text(line, x, y + i * leading, style));
    return y + lines.length * leading;
  }

  toString() { return this.ops.join('\n'); }
}

// ---------------------------------------------------------------------------
// Document assembly
// ---------------------------------------------------------------------------

/**
 * Assemble pages into a complete PDF 1.4 file. Deterministic bytes:
 * fixed object order, no creation date, no document id.
 */
export function buildPdf(pages, { title = 'Workbook', author = 'Workbook Factory' } = {}) {
  const fontEntries = Object.values(FONTS);
  // 1 catalog, 2 pages, 3..6 fonts, then page/content pairs, then info.
  const firstPageObj = 3 + fontEntries.length;
  const infoObj = firstPageObj + pages.length * 2;
  const objects = new Map();

  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, i) => `${firstPageObj + i * 2} 0 R`).join(' ');
  objects.set(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  fontEntries.forEach((font, i) => {
    objects.set(3 + i,
      `<< /Type /Font /Subtype /Type1 /BaseFont /${font.base} /Encoding /WinAnsiEncoding >>`);
  });
  const fontDict = fontEntries.map((font, i) => `/${font.id} ${3 + i} 0 R`).join(' ');

  pages.forEach((page, i) => {
    const pageObj = firstPageObj + i * 2;
    const stream = page.toString();
    objects.set(pageObj,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] ` +
      `/Resources << /Font << ${fontDict} >> >> /Contents ${pageObj + 1} 0 R >>`);
    objects.set(pageObj + 1,
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });

  const cleanTitle = escapePdfString(sanitiseWinAnsi(title));
  const cleanAuthor = escapePdfString(sanitiseWinAnsi(author));
  objects.set(infoObj, `<< /Title (${cleanTitle}) /Author (${cleanAuthor}) /Creator (Workbook Factory) >>`);

  let pdf = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [0];
  for (let n = 1; n <= infoObj; n += 1) {
    offsets[n] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${n} 0 obj\n${objects.get(n)}\nendobj\n`;
  }
  const xrefAt = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${infoObj + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= infoObj; n += 1) {
    pdf += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${infoObj + 1} /Root 1 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
