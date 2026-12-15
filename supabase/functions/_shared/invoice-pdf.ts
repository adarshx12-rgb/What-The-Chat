// Draws an invoice on one A4 page. The same input always gives the same
// bytes, because Resend refuses a retry whose content changed.
// Uses the PDF's built-in Helvetica: embedding a font took more processor time
// than Supabase allows one run (2 s). Helvetica has no rupee sign, so that one
// is drawn as a shape.
import { PDFDocument, type PDFFont, rgb, StandardFonts } from 'npm:pdf-lib@1.17.1';
import type { InvoiceDoc } from './invoice-doc.ts';

const INK = rgb(0.035, 0.09, 0.18);
const MUTED = rgb(0.29, 0.33, 0.41);
const LINE = rgb(0.79, 0.83, 0.88);
// The rupee glyph of Roboto (OFL), per 1000 units of font size.
const RUPEE = {
  regular: { width: 517, path: 'M497 -537 474 -460H21L43 -537ZM293 0 35 -302 35 -362H154Q206 -362 240 -380Q273 -397 291 -427Q308 -457 308 -494Q308 -535 292 -567Q275 -598 241 -616Q207 -634 151 -634H22L45 -711H151Q236 -711 291 -685Q347 -660 374 -611Q401 -562 401 -493Q401 -433 379 -386Q356 -339 304 -312Q252 -285 164 -285L404 -6V0ZM497 -711 474 -634H109L131 -711Z' },
  bold: { width: 526, path: 'M506 -532 480 -438H20L45 -532ZM269 0 34 -279 34 -362H149Q188 -362 214 -378Q240 -393 253 -420Q266 -447 266 -479Q266 -514 254 -540Q242 -566 216 -581Q191 -596 148 -596H20L49 -711H148Q235 -711 294 -685Q352 -658 382 -609Q411 -559 411 -489Q411 -427 392 -381Q372 -334 330 -304Q287 -275 218 -262L430 -7V0ZM506 -711 481 -617H100L125 -711Z' },
};
const W = 595.28, H = 841.89, M = 48;

type Font = { pdf: PDFFont; rupee: { width: number; path: string }; chars: Set<number> };

function widthOf(text: string, font: Font, size: number): number {
  return text.split('₹').reduce((w, part, i) => w + (i ? font.rupee.width * size / 1000 : 0) + font.pdf.widthOfTextAtSize(part, size), 0);
}

/** Letters Helvetica doesn't have (an email address in Hindi, say) print as "?". */
function printable(text: string, font: Font): string {
  return [...text].map((ch) => ch === '₹' || /\s/.test(ch) || font.chars.has(ch.codePointAt(0)!) ? ch : '?').join('');
}

function wrap(text: string, font: Font, size: number, width: number): string[] {
  const out: string[] = [];
  let line = '';
  const fits = (s: string) => widthOf(s, font, size) <= width;
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (line && fits(line + ' ' + word)) { line += ' ' + word; continue; }
    if (line) out.push(line);
    while (!fits(word)) { // one very long word, such as an email address
      let n = word.length - 1;
      while (n > 1 && !fits(word.slice(0, n))) n--;
      out.push(word.slice(0, n));
      word = word.slice(n);
    }
    line = word;
  }
  if (line) out.push(line);
  return out;
}

export async function invoicePdf(doc: InvoiceDoc, issuedAt: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const load = async (name: StandardFonts, rupee: Font['rupee']): Promise<Font> => {
    const font = await pdf.embedFont(name);
    return { pdf: font, rupee, chars: new Set(font.getCharacterSet()) };
  };
  const regular = await load(StandardFonts.Helvetica, RUPEE.regular);
  const bold = await load(StandardFonts.HelveticaBold, RUPEE.bold);
  pdf.setTitle(`${doc.title} ${doc.number}`);
  pdf.setAuthor(doc.sellerTrade);
  pdf.setCreationDate(new Date(issuedAt));
  pdf.setModificationDate(new Date(issuedAt));
  const page = pdf.addPage([W, H]);

  type Style = { font?: Font; size?: number; color?: typeof INK; width?: number; right?: boolean };
  // Draws wrapped text with its first baseline at y; returns the next baseline.
  const put = (text: string, x: number, y: number, s: Style = {}): number => {
    const { font = regular, size = 10.5, color = INK, width = W - M - x, right = false } = s;
    for (const line of wrap(printable(text, font), font, size, width)) {
      let at = right ? x - widthOf(line, font, size) : x;
      line.split('₹').forEach((part, i) => {
        if (i) {
          page.drawSvgPath(font.rupee.path, { x: at, y, scale: size / 1000, color });
          at += font.rupee.width * size / 1000;
        }
        if (part) page.drawText(part, { x: at, y, size, font: font.pdf, color });
        at += font.pdf.widthOfTextAtSize(part, size);
      });
      y -= size * 1.45;
    }
    return y;
  };
  const label = (text: string, x: number, y: number, right = false) =>
    put(text.toUpperCase(), x, y, { size: 8, color: MUTED, right, width: 220 }) - 3;
  const rule = (y: number, thickness: number, color = LINE) =>
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness, color });

  const R = W - M;
  let left = put(doc.title, M, H - 66, { font: bold, size: 20 }) - 2;
  left = put(doc.sellerTrade, M, left, { font: bold, size: 12, width: 290 });
  if (doc.sellerLegal !== doc.sellerTrade) left = put(doc.sellerLegal, M, left, { width: 290 });
  left = put(doc.sellerAddress, M, left, { width: 290 });

  let right = label(doc.numberLabel, R, H - 58, true);
  right = put(doc.number, R, right, { font: bold, size: 12, right: true, width: 180 }) - 4;
  right = label('Date', R, right, true);
  right = put(doc.date, R, right, { right: true, width: 180 });
  if (doc.against) right = put(doc.against, R, right, { right: true, width: 180 });

  let y = Math.min(left, right) - 4;
  rule(y, 1.5, INK);
  y -= 24;
  let a = label('Billed to', M, y);
  a = put(doc.buyer, M, a, { width: 240 });
  if (doc.buyerLocation) a = put(doc.buyerLocation, M, a, { width: 240 });
  const b = put(doc.placeOfSupply, 320, label('Place of supply', 320, y));

  y = Math.min(a, b) - 18;
  label('Description', M, y);
  label('SAC', 360, y);
  label('Amount', R, y, true);
  y -= 8;
  rule(y, 0.75);
  for (const r of doc.rows) {
    y -= 17;
    const next = put(r.label, M, y, { width: 290 });
    if (r.sac) put(r.sac, 360, y);
    put(r.amount, R, y, { right: true, width: 120 });
    y = next + 7;
    rule(y, 0.75);
  }
  rule(y, 1.5, INK);
  y -= 19;
  put('Total', M, y, { font: bold, size: 12 });
  put(doc.total, R, y, { font: bold, size: 12, right: true, width: 160 });
  y = put(doc.words, M, label('Amount in words', M, y - 32));
  for (const n of doc.notes) y = put(n, M, y - 12);
  put(doc.footer, M, y - 28, { size: 8.5, color: MUTED });
  return await pdf.save();
}
