import { escapeHtml } from '@/lib/escape';
import { DIALOG_CLOSE_MS, openPrintWindow, posterFontFaces } from './printGarageSaleSign';
import { SALE_TAG_CSS } from './saleTagStyles';

// Sale tags print 3 across and 4 down on A4. See saleTagStyles.js for the sizes.
export const TAGS_PER_SHEET = 12;
export const MAX_TAG_SHEETS = 10;
export const MAX_TAGS = TAGS_PER_SHEET * MAX_TAG_SHEETS;
const MAX_PRICE_CENTS = 999999; // $9,999.99
// The price's widest letter, in ems, in Anton, and the room for it on the tag, in mm.
const PRICE_CHAR_WIDTH = 0.5;
const PRICE_WIDTH_MM = 46;
const PRICE_MAX_MM = 17;

// What someone types as a price, in cents: "5", "$5", "2.50", "$1,000", "50c" or "free".
// Returns null if it isn't a price.
export function parseTagPrice(text) {
  const value = String(text ?? '').trim().toLowerCase().replace(/[\s,$]/g, '');
  if (value === 'free') return 0;
  let cents = null;
  const centsMatch = value.match(/^(\d{1,3})(c|¢|cents?)$/);
  if (centsMatch) {
    cents = Number(centsMatch[1]);
  } else if (/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(value)) {
    cents = Math.round(Number(value) * 100);
  }
  if (cents === null || cents <= 0 || cents > MAX_PRICE_CENTS) return null;
  return cents;
}

// Cents as a tag shows them: 0 -> "FREE", 50 -> "50c", 500 -> "$5", 250 -> "$2.50", 100000 -> "$1,000".
export function formatTagPrice(cents) {
  if (cents === 0) return 'FREE';
  if (cents < 100) return `${cents}c`;
  const dollars = cents / 100;
  const digits = cents % 100 === 0 ? 0 : 2;
  return `$${dollars.toLocaleString('en-AU', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

// What's wrong with the prices and counts entered, or '' if they can be printed.
// `entries` is [{ price: '5', count: '12' }].
export function saleTagsProblem(entries) {
  if (!entries.length) return 'Add at least one price.';
  let total = 0;
  for (const { price, count } of entries) {
    if (parseTagPrice(price) === null) {
      return String(price ?? '').trim()
        ? `"${String(price).trim()}" isn't a price. Try 5, 2.50 or 50c.`
        : 'Enter a price for each row, or remove the empty row.';
    }
    const number = Number(count);
    if (!Number.isInteger(number) || number < 1) return 'Each price needs at least 1 tag.';
    total += number;
  }
  if (total > MAX_TAGS) return `That's ${total} tags. You can print up to ${MAX_TAGS} at a time.`;
  return '';
}

// One label per tag, in the order entered: [{ price: '2', count: '2' }] -> ['$2', '$2'].
export function priceTagLabels(entries) {
  return entries.flatMap(({ price, count }) => Array(Number(count)).fill(formatTagPrice(parseTagPrice(price))));
}

// Blank tags to write on: `null` labels.
export function blankTagLabels(sheets) {
  return Array(sheets * TAGS_PER_SHEET).fill(null);
}

export function tagPriceSize(label) {
  return Math.min(PRICE_MAX_MM, Math.floor((PRICE_WIDTH_MM / (label.length * PRICE_CHAR_WIDTH)) * 10) / 10);
}

// The tag's outline and printed string hole, in tenths of a millimetre. A plain rectangle, so
// it's quick to cut out with straight cuts.
const TAG_SVG = `
  <svg class="tag-shape" viewBox="0 0 560 600" aria-hidden="true">
    <rect class="tag-body" x="4" y="4" width="552" height="592" />
    <rect class="tag-stitch" x="30" y="30" width="500" height="540" />
    <circle class="tag-ring" cx="280" cy="95" r="46" />
    <circle class="tag-hole" cx="280" cy="95" r="24" />
  </svg>`;

function tagHtml(label, logoUrl) {
  const price = label === null
    ? '<div class="tag-blank"><span class="tag-dollar">$</span><span class="tag-line"></span></div>'
    : `<div class="tag-price" style="font-size: ${tagPriceSize(label)}mm">${escapeHtml(label)}</div>`;
  return `
      <div class="tag">${TAG_SVG}
        <img src="${logoUrl}" alt="Urban Garage Sales" class="tag-logo">
        <div class="tag-label">Price</div>
        ${price}
        <div class="tag-site">urbangaragesales.com.au</div>
      </div>`;
}

// Full HTML document for the tags: `labels` holds one price per tag, or null for a blank tag.
export function buildSaleTagsHtml(labels, { logoUrl, fontsUrl = '/fonts' }) {
  const sheets = [];
  for (let start = 0; start < labels.length; start += TAGS_PER_SHEET) {
    const tags = labels.slice(start, start + TAGS_PER_SHEET).map((label) => tagHtml(label, logoUrl)).join('');
    sheets.push(`
    <div class="sheet">${tags}
    </div>`);
  }
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Sale Tags - Urban Garage Sales</title>
      <style>${posterFontFaces(fontsUrl)}${SALE_TAG_CSS}</style>
    </head>
    <body>
      <p class="print-note">Printing your sale tags. Print at 100% (Actual size), then cut around each tag. This window closes when you finish.</p>${sheets.join('')}
    </body>
    </html>
  `;
}

export function printSaleTags(labels) {
  const baseUrl = window.location.origin;
  const html = buildSaleTagsHtml(labels, { logoUrl: `${baseUrl}/logo-header.webp`, fontsUrl: `${baseUrl}/fonts` });
  openPrintWindow(html, 'sale-tags-print', 'your sale tags');
}

// Print once the dialog has closed: see printAfterDialogCloses in printGarageSaleSign.js.
export function printTagsAfterDialogCloses(labels) {
  setTimeout(() => printSaleTags(labels), DIALOG_CLOSE_MS);
}
