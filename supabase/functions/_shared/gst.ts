// GST rules for Texting Studio sales. Pure functions, unit-tested in gst.test.ts.
// All money is in integer minor units (paise / cents).

// GST portal state codes. Keep in sync with assets/gst-states.js (a test checks).
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
  '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
  '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
  '97': 'Other Territory',
};

export function isStateCode(code: unknown): code is string {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(GST_STATES, code);
}

// Billing countries (ISO 3166). Keep in sync with assets/gst-states.js (a test checks).
export const COUNTRY_CODES = new Set(
  'AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' '),
);

export type Location = { country: string; state: string | null };

// India needs a GST state; every other country is stored without one.
export function cleanLocation(country: unknown, state: unknown): Location | null {
  if (typeof country !== 'string' || !COUNTRY_CODES.has(country)) return null;
  if (country !== 'IN') return { country, state: null };
  return isStateCode(state) ? { country, state } : null;
}

export function currencyFor(loc: Location): 'INR' | 'USD' {
  return loc.country === 'IN' ? 'INR' : 'USD';
}

// What goes on the Razorpay order / subscription. The invoice reads it back
// from there, so a later change of location never rewrites old invoices.
export function locationNotes(loc: Location): Record<string, string> {
  return loc.state ? { country: loc.country, state: loc.state } : { country: loc.country };
}

export type Treatment = 'domestic' | 'export';
export const EXPORT_PLACE = '96'; // GSTR-1 code for "outside India"

export type TaxInput = {
  totalMinor: number;
  currency: 'INR' | 'USD';
  international: boolean | null;
  inrValueMinor: number | null;
  buyerState: string | null;
  sellerState: string;
};

export type TaxResult = {
  treatment: Treatment;
  currency: 'INR' | 'USD';
  placeOfSupply: string;
  taxableMinor: number;
  cgstMinor: number;
  utgstMinor: number;
  igstMinor: number;
  totalMinor: number;
  inrValueMinor: number | null;
};

// The amount paid always includes GST (18%). Work back from the total so the
// lines add up exactly: taxable = round(total / 1.18), GST = the rest.
export function taxSplit(t: TaxInput): TaxResult {
  if (t.currency === 'USD' && t.international === true) {
    return {
      treatment: 'export', currency: 'USD', placeOfSupply: EXPORT_PLACE,
      taxableMinor: t.totalMinor, cgstMinor: 0, utgstMinor: 0, igstMinor: 0,
      totalMinor: t.totalMinor, inrValueMinor: t.inrValueMinor,
    };
  }
  // Domestic. A USD payment on an Indian (or unknown) card is billed in INR
  // from Razorpay's INR value; the buyer's state isn't known, so the place of
  // supply is the seller's own state.
  const usdDomestic = t.currency === 'USD';
  const currency = usdDomestic && t.inrValueMinor != null ? 'INR' : t.currency;
  const total = usdDomestic && t.inrValueMinor != null ? t.inrValueMinor : t.totalMinor;
  const place = !usdDomestic && isStateCode(t.buyerState) ? t.buyerState : t.sellerState;
  const taxable = Math.round(total / 1.18);
  const gst = total - taxable;
  const intra = place === t.sellerState;
  const cgst = intra ? Math.round(gst / 2) : 0;
  return {
    treatment: 'domestic', currency, placeOfSupply: place,
    taxableMinor: taxable, cgstMinor: cgst, utgstMinor: intra ? gst - cgst : 0, igstMinor: intra ? 0 : gst,
    totalMinor: total, inrValueMinor: currency === 'INR' ? total : t.inrValueMinor,
  };
}

// Financial year (April to March) by India time, e.g. '2627' for FY 2026-27.
export function fySeries(issuedAt: Date): string {
  const ist = new Date(issuedAt.getTime() + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return String(start % 100).padStart(2, '0') + String((start + 1) % 100).padStart(2, '0');
}

export function formatInvoiceNo(prefix: 'TS' | 'CN', fy: string, n: number): string {
  return `${prefix}/${fy}/${String(n).padStart(6, '0')}`;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function upTo99(n: number): string {
  if (n < 20) return ONES[n];
  return [TENS[Math.floor(n / 10)], ONES[n % 10]].filter(Boolean).join(' ');
}

function upTo999(n: number): string {
  const h = Math.floor(n / 100);
  return [h ? ONES[h] + ' Hundred' : '', upTo99(n % 100)].filter(Boolean).join(' ');
}

// Indian grouping for rupees (crore, lakh, thousand); international for dollars.
function wholeWords(n: number, indian: boolean): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const groups: [number, string][] = indian
    ? [[1e7, 'Crore'], [1e5, 'Lakh'], [1e3, 'Thousand']]
    : [[1e9, 'Billion'], [1e6, 'Million'], [1e3, 'Thousand']];
  for (const [size, name] of groups) {
    const q = Math.floor(n / size);
    if (q) { parts.push(wholeWords(q, indian) + ' ' + name); n %= size; }
  }
  if (n) parts.push(upTo999(n));
  return parts.join(' ');
}

export function amountInWords(minor: number, currency: 'INR' | 'USD'): string {
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const inr = currency === 'INR';
  let s = (inr ? 'Rupees ' : 'US Dollars ') + wholeWords(whole, inr);
  if (frac) s += ' and ' + upTo99(frac) + (inr ? ' Paise' : ' Cents');
  return (minor < 0 ? 'Minus ' : '') + s + ' Only';
}
