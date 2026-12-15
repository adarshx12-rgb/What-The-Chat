// What an invoice says (the PDF) and what its email says. Pure, unit-tested in
// invoice-doc.test.ts.
import { amountInWords, GST_STATES } from './gst.ts';

/** The public.invoices columns an invoice is printed from. */
export type InvoiceRow = {
  id: number;
  invoice_no: string;
  kind: 'invoice' | 'credit_note';
  buyer_email: string | null;
  buyer_country: string | null;
  issued_at: string;
  item: string;
  description: string;
  currency: 'INR' | 'USD';
  treatment: 'domestic' | 'export';
  place_of_supply: string;
  taxable_minor: number;
  cgst_minor: number;
  utgst_minor: number;
  igst_minor: number;
  total_minor: number;
  seller_legal_name: string;
  seller_trade_name: string;
  seller_address: string;
  seller_state_code: string;
  seller_gstin: string;
  sac_code: string;
  lut_arn: string | null;
  credit_reason: string | null;
};

export type InvoiceDoc = {
  title: string;
  numberLabel: string;
  number: string;
  date: string;
  against: string | null;
  sellerTrade: string;
  sellerLegal: string;
  sellerAddress: string;
  buyer: string;
  buyerLocation: string | null;
  placeOfSupply: string;
  rows: { label: string; sac: string; amount: string }[];
  total: string;
  words: string;
  notes: string[];
  footer: string;
};

// Union territories without a legislature charge UTGST; states charge SGST.
const UT_CODES = ['04', '26', '31', '35', '38', '97'];

function money(minor: number, currency: 'INR' | 'USD'): string {
  const n = (Math.abs(minor) / 100).toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US',
    { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (minor < 0 ? '-' : '') + (currency === 'INR' ? '₹' : '$') + n;
}

function countryName(code: string): string {
  if (code === 'KR') return 'South Korea';
  try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code; } catch { return code; }
}

export function invoiceDoc(inv: InvoiceRow, originalNo: string | null): InvoiceDoc {
  const credit = inv.kind === 'credit_note';
  const c = inv.currency;
  const state = GST_STATES[inv.place_of_supply];
  const rows = [{ label: inv.description, sac: inv.sac_code, amount: money(inv.taxable_minor, c) }];
  const tax = (label: string, minor: number) => { if (minor) rows.push({ label, sac: '', amount: money(minor, c) }); };
  tax('CGST 9%', inv.cgst_minor);
  tax((UT_CODES.includes(inv.seller_state_code) ? 'UTGST' : 'SGST') + ' 9%', inv.utgst_minor);
  tax('IGST 18%', inv.igst_minor);

  const notes: string[] = [];
  if (inv.treatment === 'export') {
    notes.push(`Supply meant for export under LUT without payment of integrated tax (LUT ARN ${inv.lut_arn}).`);
  }
  if (credit && inv.credit_reason) notes.push('Reason: ' + inv.credit_reason);

  const country = inv.buyer_country ? countryName(inv.buyer_country) : null;
  return {
    title: credit ? 'Credit note' : 'Tax invoice',
    numberLabel: credit ? 'Credit note no.' : 'Invoice no.',
    number: inv.invoice_no,
    date: new Date(inv.issued_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }),
    against: credit && originalNo ? 'Against invoice ' + originalNo : null,
    sellerTrade: inv.seller_trade_name,
    sellerLegal: inv.seller_legal_name,
    sellerAddress: inv.seller_address,
    buyer: inv.buyer_email || 'Customer',
    buyerLocation: country && inv.buyer_country === 'IN' && state ? `${state}, ${country}` : country,
    // The seller's own state prints as just "India" (the creator's choice). GST
    // rules need the state's name only when it differs from the seller's.
    placeOfSupply: inv.treatment === 'export' ? 'Outside India'
      : inv.place_of_supply === inv.seller_state_code ? 'India'
      : state ? `${state} (${inv.place_of_supply})` : inv.place_of_supply,
    rows,
    total: money(inv.total_minor, c),
    words: amountInWords(inv.total_minor, c),
    notes,
    footer: `This is a computer-generated ${credit ? 'credit note' : 'invoice'} issued by OneBorne Creations under GSTIN ${inv.seller_gstin} `
      + 'for a digital service and needs no signature. Questions: support@textingstudio.com',
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));

/** The email around the PDF. It never mentions the seller's address. */
export function invoiceEmail(inv: InvoiceRow): { subject: string; text: string; html: string } {
  const credit = inv.kind === 'credit_note';
  const amount = money(Math.abs(inv.total_minor), inv.currency);
  const lines = credit
    ? ['Hi,', 'We have issued a credit note for your purchase:', `${inv.description}: ${amount}`, 'Your credit note is attached.']
    : ['Hi,', 'Thanks for your purchase:', `${inv.description}: ${amount}`, 'Your invoice is attached.'];
  lines.push('Questions? Just reply to this email.', 'Texting Studio');
  return {
    subject: `Your Texting Studio ${credit ? 'credit note' : 'invoice'} ${inv.invoice_no}`,
    text: lines.join('\n\n'),
    html: '<div style="font:15px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#09172e">'
      + lines.map((l) => `<p>${esc(l)}</p>`).join('') + '</div>',
  };
}
