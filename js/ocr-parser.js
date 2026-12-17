/**
 * Heuristic receipt parser used by the OCR review screen.
 *
 * The parser NEVER invents a value. If a field cannot be read from the OCR
 * text it is returned as null, flagged in `warnings`, and left blank in the
 * review form for the member to complete or correct.
 *
 * Pure module: no DOM or Firebase access, so it can be unit-tested in Node.
 */

import { computeLineTotal, formatPiastres, westernDigits } from './calculations.js?v=share20261217';

const AMOUNT_TOKEN = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.,]\d{1,2})?`;
const QTY_TOKEN = String.raw`\d{1,4}(?:\.\d{1,3})?`;

const CURRENCY_TOKENS = /(?:EGP|L\.E\.?|LE)|ج\.?\s*م\.?|جنيه/g;

const SUBTOTAL_PATTERNS = [
  /\bsub[\s-]*total\b/i,
  /\btotal\s+(?:before|excl\.?|excluding)\s+(?:tax|vat)\b/i,
  /(?:المجموع|الإجمالي|الاجمالي|إجمالي|اجمالي|مجموع)\s*(?:الفرعي|فرعي|قبل\s*(?:ال)?ضريبة)/,
  /قبل\s*(?:ال)?ضريبة(?:\s*المضافة)?/,
];

const COMPONENT_SUMMARY_PATTERNS = [
  /\btotal\s+(?:items?|qty|quantity|count|pieces?|discount|tax|vat)\b/i,
  /(?:إجمالي|اجمالي|الإجمالي|الاجمالي|المجموع|مجموع)\s*(?:ال)?(?:ضريبة|ضريبة\s*القيمة\s*المضافة|خصم|الخصم|الكمية|كمية|الأصناف|الاصناف|القطع|العدد)/,
];

const STRONG_TOTAL_PATTERNS = [
  /\bgrand\s+total\b/i,
  /\bnet\s+total\b/i,
  /\btotal\s+amount\b/i,
  /\btotal\s+(?:due|payable|to\s+pay)\b/i,
  /\b(?:amount|balance|sum)\s+(?:due|payable)\b/i,
  /\btotal\s+(?:after|incl\.?|including|inclusive|with)\b.*\b(?:tax|vat|discount)\b/i,
  /\btotal\b.*\b(?:incl\.?|including|inclusive)\s+(?:of\s+)?(?:tax|vat)\b/i,
  /(?:الإجمالي|الاجمالي|إجمالي|اجمالي)(?:\s+(?:النهائي|نهائي|الكلي|كلي|للفاتورة|للفاتورة|للمبلغ|المطلوب|المدفوع|شامل|بعد|بعد\s+الخصم))?/,
  /المجموع\s+(?:الكلي|النهائي|الإجمالي|الاجمالي)/,
  /صافي\s+المبلغ/,
  /المبلغ\s+(?:الإجمالي|الاجمالي|المطلوب|المستحق)/,
];

const TAX_PATTERNS = [
  /\bvat\b/i,
  /\btax\b/i,
  /\bv\.?\s*a\.?\s*t\.?\b/i,
  /value\s+added\s+tax/i,
  /ضريبة(?:\s+القيمة\s+المضافة|\s+المضافة)?/,
  /قيمة\s+مضافة/,
];

const TAX_ID_PATTERNS = [
  /\b(?:vat|tax)\s*(?:no\.?|num\.?|number|reg\.?|registration|id)\b/i,
  /الرقم\s*الضريب(?:ي|ى)/,
  /رقم\s*ضريب(?:ي|ى)/,
  /رقم\s*الملف\s*الضريب(?:ي|ى)/,
];

const DISCOUNT_PATTERNS = [/\bdiscount\b/i, /خصم|خصومات|تخفيض/];

const WEAK_TOTAL_PATTERNS = [
  /^total\b/i,
  /^المجموع\b/,
  /^الإجمالي\b/,
  /^الاجمالي\b/,
  /^إجمالي\b/,
  /^اجمالي\b/,
  /^grand\b/i,
];

const NON_ITEM_PATTERNS = [
  /^(?:cash|change|visa|master\s*card|mastercard|tender|amount\s+paid|paid\s+by|card\s+payment|payment\s+received|نقدا|كاش|فيزا|مدفوع|الباقي|المدفوع|شكرا|شكرًا|thank)\b/i,
  /\b(?:tel|telephone|phone|mobile|fax|whatsapp|address|invoice|receipt|date|cashier|www|http)\b/i,
  /(?:هاتف|تليفون|موبايل|فاكس|عنوان|تاريخ|فاتورة|إيصال|ايصال|الكاشير|كاشير|الرقم\s*الضريبي|رقم\s*الضريبي)/,
];

const INVOICE_STOPWORDS = new Set([
  'date', 'no', 'number', 'num', 'total', 'amount', 'to', 'from', 'for', 'tax', 'vat',
  'receipt', 'invoice', 'bill', 'copy', 'page', 'ref', 'reference', 'customer', 'client',
  'تاريخ', 'رقم', 'الفاتورة', 'فاتورة', 'الاجمالي', 'الإجمالي', 'العميل',
]);

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const ARABIC_MONTHS = {
  'يناير': 1, 'فبراير': 2, 'مارس': 3, 'أبريل': 4, 'ابريل': 4, 'إبريل': 4, 'مايو': 5,
  'يونيو': 6, 'يونيه': 6, 'يوليو': 7, 'يوليه': 7, 'أغسطس': 8, 'اغسطس': 8,
  'سبتمبر': 9, 'أكتوبر': 10, 'اكتوبر': 10, 'نوفمبر': 11, 'ديسمبر': 12,
};

const GENERIC_STORE_LINES = /^(?:tax\s+invoice|simplified\s+tax\s+invoice|invoice|receipt|sales\s+receipt|cash\s+receipt|bill|customer\s+copy|فاتورة(?:\s+ضريبية|\s+مبسطة|\s+مبيعات)?|إيصال|ايصال|فاتورة\s+ضريبية\s+مبسطة)[\s:\-]*$/i;

/** Normalize digits, Arabic decimal separators, direction marks and whitespace. */
export function normalizeReceiptText(text) {
  return westernDigits(String(text ?? ''))
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u0640]/g, '')
    .replace(/\u066b/g, '.')
    .replace(/\u066c/g, ',')
    .replace(/٪/g, '%')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\t/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function stripDiacritics(value) {
  return String(value ?? '').replace(/[\u064B-\u065F\u0670]/g, '');
}

function normalizeLine(line) {
  return stripDiacritics(westernDigits(line))
    .replace(/\u066b/g, '.')
    .replace(/\u066c/g, ',')
    .replace(/٪/g, '%')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasLetters(value) {
  return /[A-Za-z\u0600-\u06FF]/.test(String(value ?? ''));
}

function charLength(value) {
  return Array.from(String(value ?? '')).length;
}

/**
 * Parse an OCR money token into integer piastres. Returns null if the token
 * is not a valid amount. Handles "1,234.56", "1.234,56", "12,50", "1.234"
 * (thousands when the integer part is not zero), and currency suffixes.
 */
export function parseMoneyToPiastres(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return Math.round(raw * 100);
  }
  let text = normalizeLine(raw).replace(/\u00a0/g, ' ');
  text = text.replace(CURRENCY_TOKENS, ' ').replace(/\s+/g, '');
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1);
  } else if (text.startsWith('+')) {
    text = text.slice(1);
  }
  text = text.replace(/[.,]+$/, '');
  if (!text || !/^[0-9.,]+$/.test(text) || !/\d/.test(text)) return null;

  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  let decimalSep = null;

  if (lastComma >= 0 && lastDot >= 0) {
    decimalSep = lastComma > lastDot ? ',' : '.';
  } else if (lastComma >= 0) {
    const parts = text.split(',');
    if (parts.length === 2) {
      const [whole, frac] = parts;
      if (frac.length >= 1 && frac.length <= 2) decimalSep = ',';
      else if (frac.length === 3 && whole === '0') decimalSep = ',';
    }
  } else if (lastDot >= 0) {
    const parts = text.split('.');
    if (parts.length === 2) {
      const [whole, frac] = parts;
      if (frac.length >= 1 && frac.length <= 2) decimalSep = '.';
      else if (frac.length === 3 && whole === '0') decimalSep = '.';
    }
  }

  let wholeStr;
  let fracStr;
  if (decimalSep) {
    const index = text.lastIndexOf(decimalSep);
    wholeStr = text.slice(0, index).replace(/[.,]/g, '');
    fracStr = text.slice(index + 1);
  } else {
    wholeStr = text.replace(/[.,]/g, '');
    fracStr = '';
  }
  wholeStr = wholeStr.replace(/^0+(?=\d)/, '') || '0';
  if (!/^\d+$/.test(wholeStr) || (fracStr && !/^\d+$/.test(fracStr))) return null;
  if (wholeStr.length > 12 || fracStr.length > 3) return null;

  const wholeValue = Number(wholeStr);
  let piastres = wholeValue * 100 + Number((fracStr + '00').slice(0, 2));
  if (fracStr.length > 2 && Number(fracStr[2]) >= 5) piastres += 1;
  if (!Number.isSafeInteger(piastres)) return null;
  return negative ? -piastres : piastres;
}

function scrubCurrency(line) {
  return line
    .replace(/(^|[^A-Za-z])(?:EGP|L\.E\.?|LE)(?=\s*\d)/gi, '$1 ')
    .replace(/(\d)\s*(?:EGP|L\.E\.?|LE)(?![A-Za-z])/gi, '$1 ')
    .replace(/(\d)\s*ج\.?\s*م\.?/g, '$1 ')
    .replace(/(^|[^A-Za-z\u0600-\u06FF])جنيه(?=\s*\d)/g, '$1 ')
    .replace(/(\d)\s*جنيه/g, '$1 ');
}

/** Return numeric amount tokens from a line, skipping percentages, dates and codes. */
function extractAmountCandidates(line) {
  const cleaned = scrubCurrency(line);
  const regex = new RegExp(AMOUNT_TOKEN, 'g');
  const results = [];
  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    const token = match[0];
    const before = cleaned[match.index - 1] || '';
    const after = cleaned.slice(match.index + token.length);
    if (/[A-Za-z\u0600-\u06FF/]/.test(before)) continue;
    if (/^\s*%/.test(after)) continue;
    if (/^\//.test(after)) continue;
    if (/^[A-Za-z\u0600-\u06FF]/.test(after)) continue;
    if (/^-\d/.test(after)) continue;
    if (before === '.' || before === ',') continue;
    const value = parseMoneyToPiastres(token);
    if (value !== null) results.push({ raw: token, value, index: match.index });
  }
  return results;
}

function lastAmount(line) {
  const candidates = extractAmountCandidates(line);
  return candidates.length ? candidates[candidates.length - 1].value : null;
}

/**
 * Classify a single receipt line as subtotal, total, tax, discount, or null.
 * Order matters: "Grand Total incl. VAT" must be a total, not tax.
 */
export function classifyReceiptLine(rawLine) {
  const line = normalizeLine(rawLine);
  if (!line) return null;

  if (SUBTOTAL_PATTERNS.some((re) => re.test(line))) {
    return { type: 'subtotal', score: 3, amount: lastAmount(line), line };
  }

  const componentSummary = COMPONENT_SUMMARY_PATTERNS.some((re) => re.test(line));
  if (!componentSummary && STRONG_TOTAL_PATTERNS.some((re) => re.test(line))) {
    return { type: 'total', score: 3, amount: lastAmount(line), line };
  }

  const isTaxId = TAX_ID_PATTERNS.some((re) => re.test(line));
  if (!isTaxId && TAX_PATTERNS.some((re) => re.test(line))) {
    return { type: 'tax', score: 2, amount: lastAmount(line), line };
  }

  if (DISCOUNT_PATTERNS.some((re) => re.test(line))) {
    return { type: 'discount', score: 2, amount: lastAmount(line), line };
  }

  // Aggregate rows such as "Total items 4" are not monetary totals.
  if (componentSummary) return null;

  if (WEAK_TOTAL_PATTERNS.some((re) => re.test(line))) {
    return { type: 'total', score: 1, amount: lastAmount(line), line };
  }

  return null;
}

function makeIsoDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function normalizeYear(year) {
  if (year >= 100) return year;
  return year < 70 ? 2000 + year : 1900 + year;
}

function parseDateFromLine(line) {
  const text = normalizeLine(line);
  const results = [];

  // ISO: 2026-12-05 or 2026/12/05
  let match = text.match(/\b(20\d{2})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/);
  if (match) {
    const iso = makeIsoDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (iso) results.push({ value: iso, ambiguous: false, isIso: true, raw: match[0] });
  }

  // Numeric day/month/year or month/day/year
  match = text.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
  if (match) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const year = normalizeYear(Number(match[3]));
    let day;
    let month;
    let ambiguous = false;
    if (first > 12 && second <= 12) {
      day = first;
      month = second;
    } else if (second > 12 && first <= 12) {
      day = second;
      month = first;
      ambiguous = true;
    } else if (first <= 12 && second <= 12) {
      // Egyptian receipts are day-first. Keep the assumption visible to the reviewer.
      day = first;
      month = second;
      ambiguous = true;
    } else {
      day = NaN;
      month = NaN;
    }
    const iso = makeIsoDate(year, month, day);
    if (iso) results.push({ value: iso, ambiguous, isIso: false, raw: match[0] });
  }

  // 12 Dec 2026 / 12 December 2026
  match = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/);
  if (match) {
    const month = MONTHS[match[2].toLowerCase()];
    const iso = makeIsoDate(Number(match[3]), month, Number(match[1]));
    if (iso) results.push({ value: iso, ambiguous: false, isIso: false, raw: match[0] });
  }

  // Dec 12, 2026
  match = text.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (match) {
    const month = MONTHS[match[1].toLowerCase()];
    const iso = makeIsoDate(Number(match[3]), month, Number(match[2]));
    if (iso) results.push({ value: iso, ambiguous: false, isIso: false, raw: match[0] });
  }

  // 12 ديسمبر 2026 or ديسمبر 12, 2026
  const arabicMonthNames = Object.keys(ARABIC_MONTHS).join('|');
  match = text.match(new RegExp(`(\\d{1,2})\\s+(${arabicMonthNames})\\s+(\\d{4})`));
  if (match) {
    const iso = makeIsoDate(Number(match[3]), ARABIC_MONTHS[match[2]], Number(match[1]));
    if (iso) results.push({ value: iso, ambiguous: false, isIso: false, raw: match[0] });
  }
  match = text.match(new RegExp(`(${arabicMonthNames})\\s+(\\d{1,2})\\s*[،,]?\\s*(\\d{4})`));
  if (match) {
    const iso = makeIsoDate(Number(match[3]), ARABIC_MONTHS[match[1]], Number(match[2]));
    if (iso) results.push({ value: iso, ambiguous: false, isIso: false, raw: match[0] });
  }

  return results;
}

function extractDate(lines) {
  const candidates = [];
  const limit = Math.min(lines.length, 18);
  for (let i = 0; i < limit; i += 1) {
    const line = lines[i];
    const parsed = parseDateFromLine(line);
    if (!parsed.length) continue;
    const labeled = /\b(?:date|dated|issued|issue\s+date|invoice\s+date)\b/i.test(line) || /تاريخ|التاريخ|إصدار/.test(line);
    for (const candidate of parsed) {
      let score = labeled ? 5 : 3;
      if (candidate.isIso) score += 1;
      if (i < 8) score += 1;
      if (candidate.ambiguous) score -= 1;
      if (/\b(?:due|expiry|expires|valid\s+until)\b/i.test(line)) score -= 2;
      candidates.push({ ...candidate, score, lineIndex: i, labeled });
    }
  }
  if (!candidates.length) return { value: null, confidence: 0, ambiguous: false };
  candidates.sort((a, b) => b.score - a.score || a.lineIndex - b.lineIndex);
  const best = candidates[0];
  const confidence = Math.max(0.4, Math.min(0.94, 0.62 + (best.labeled ? 0.16 : 0) + (best.isIso ? 0.1 : 0) + (best.lineIndex < 6 ? 0.06 : 0) - (best.ambiguous ? 0.14 : 0)));
  return { value: best.value, confidence, ambiguous: best.ambiguous, raw: best.raw };
}

function extractInvoiceNumber(lines) {
  const candidates = [];
  const dateLike = /^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}$/;

  const push = (rawValue, score, lineIndex, pattern) => {
    let value = String(rawValue ?? '').trim().replace(/^[:\-#]+|[.,;:]+$/g, '');
    if (!value || value.length < 2 || value.length > 40) return;
    if (dateLike.test(value)) return;
    if (INVOICE_STOPWORDS.has(value.toLowerCase())) return;
    if (!/\d/.test(value)) return;
    candidates.push({ value, score, lineIndex, pattern });
  };

  lines.slice(0, 24).forEach((rawLine, lineIndex) => {
    const line = normalizeLine(rawLine);

    const labelPatterns = [
      /\b(?:tax\s+invoice|invoice|inv|receipt|bill)\s*(?:no\.?|number|num\.?|#)\s*[:#\-]?\s*([A-Za-z0-9][A-Za-z0-9\-\/.]{1,30})/i,
      /\b(?:tax\s+invoice|invoice|inv|receipt|bill)\s*[:#]\s*([A-Za-z0-9][A-Za-z0-9\-\/.]{1,30})/i,
    ];
    for (const re of labelPatterns) {
      const match = line.match(re);
      if (match) push(match[1], 4, lineIndex, 'label');
    }

    const arabicPatterns = [
      /(?:رقم\s*(?:الفاتورة|الايصال|الإيصال|الوصل)|(?:الفاتورة|فاتورة|الإيصال|الايصال|إيصال|ايصال|الوصل)\s*رقم)\s*[:#\-]?\s*([A-Za-z0-9][A-Za-z0-9\-\/.]{1,30})/,
      /(?:الفاتورة|فاتورة|الإيصال|الايصال|إيصال|ايصال|الوصل)\s*[:#]\s*([A-Za-z0-9][A-Za-z0-9\-\/.]{1,30})/,
    ];
    for (const re of arabicPatterns) {
      const match = line.match(re);
      if (match) push(match[1], 4, lineIndex, 'label-ar');
    }

    const prefixed = line.match(/\b((?:INV|REC|RCPT|BILL)[\-\/]?\d[A-Z0-9\-\/]{1,24})\b/i);
    if (prefixed) push(prefixed[1].toUpperCase(), 2, lineIndex, 'prefix');
  });

  if (!candidates.length) return { value: null, confidence: 0 };
  candidates.sort((a, b) => b.score - a.score || a.lineIndex - b.lineIndex);
  const best = candidates[0];
  return { value: best.value, confidence: best.score >= 4 ? 0.88 : 0.66 };
}

function extractStoreName(lines) {
  const skip = [
    /^(?:tax\s+invoice|simplified\s+tax\s+invoice|invoice|receipt|sales\s+receipt|cash\s+receipt|bill|customer\s+copy|فاتورة(?:\s+ضريبية|\s+مبسطة|\s+مبيعات)?|إيصال|ايصال)[\s:\-]*$/i,
    /\b(?:tel|telephone|phone|mobile|fax|whatsapp|address|email|www|http|invoice|receipt|date)\b/i,
    /(?:هاتف|تليفون|موبايل|فاكس|عنوان|بريد|الموقع|الرقم\s*الضريبي|رقم\s*الضريبي|الرقم\s*الضريبى|رقم\s*الضريبى|تاريخ|فاتورة|إيصال|ايصال)/,
    /^[\d\s+\-/().:#]+$/,
  ];
  for (let i = 0; i < Math.min(lines.length, 9); i += 1) {
    const line = normalizeLine(lines[i]).replace(/^[\-•*·]+\s*/, '').trim();
    if (!line || charLength(line) < 2 || charLength(line) > 100) continue;
    if (!hasLetters(line)) continue;
    if (GENERIC_STORE_LINES.test(line)) continue;
    if (skip.some((re) => re.test(line))) continue;
    const letterCount = (line.match(/[A-Za-z\u0600-\u06FF]/g) || []).length;
    if (letterCount < 3) continue;
    if (classifyReceiptLine(lines[i])) continue;
    if (parseLineItemLine(lines[i], i)) continue;
    return {
      value: line,
      confidence: i <= 1 ? 0.8 : i <= 3 ? 0.68 : 0.52,
    };
  }
  return { value: null, confidence: 0 };
}

function cleanDescription(value) {
  return String(value ?? '')
    .replace(/^[\s\-–—•*·:]+/, '')
    .replace(/[\s\-–—:.;,]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseQty(value) {
  const quantity = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) return null;
  return quantity;
}

/**
 * Attempt to read a single line item. Returns null if the line does not look
 * like an item row. Missing components (e.g. line total) are kept null.
 */
function parseLineItemLine(rawLine, lineIndex) {
  const line = normalizeLine(rawLine);
  if (!line) return null;
  if (classifyReceiptLine(line)) return null;
  if (NON_ITEM_PATTERNS.some((re) => re.test(line))) return null;

  const cleaned = scrubCurrency(line).replace(/[×✕✖]/g, 'x').replace(/\s+/g, ' ').trim();
  let desc = null;
  let qty = null;
  let unit = null;
  let total = null;
  let pattern = '';

  // Pattern A: Description 2 x 350.00 = 700.00
  let match = cleaned.match(
    new RegExp(`^(.+?)\\s+(${QTY_TOKEN})\\s*[xX*]\\s*(${AMOUNT_TOKEN})\\s*(?:=|:)?\\s*(${AMOUNT_TOKEN})\\s*$`)
  );
  const numbered = cleaned.match(
    new RegExp(`^(${QTY_TOKEN})\\s*[xX*]\\s*(${AMOUNT_TOKEN})\\s*(?:=|:)?\\s*(${AMOUNT_TOKEN})\\s+(.+)$`)
  );
  if (match && hasLetters(match[1])) {
    desc = cleanDescription(match[1]);
    qty = parseQty(match[2]);
    unit = parseMoneyToPiastres(match[3]);
    total = parseMoneyToPiastres(match[4]);
    pattern = 'multiply';
  } else if (numbered && hasLetters(numbered[4])) {
    desc = cleanDescription(numbered[4]);
    qty = parseQty(numbered[1]);
    unit = parseMoneyToPiastres(numbered[2]);
    total = parseMoneyToPiastres(numbered[3]);
    pattern = 'multiply-leading';
  }

  // Pattern B: Description Qty: 2 Price: 350.00 Total: 700.00
  if (!desc) {
    match = cleaned.match(
      new RegExp(
        `^(.+?)\\s*(?:qty|quantity)\\s*[:=]?\\s*(${QTY_TOKEN})\\s*[,;]?\\s*(?:unit\\s*price|price)\\s*[:=]?\\s*(${AMOUNT_TOKEN})\\s*[,;]?\\s*(?:line\\s*total|total)\\s*[:=]?\\s*(${AMOUNT_TOKEN})\\s*$`,
        'i'
      )
    );
    if (match && hasLetters(match[1])) {
      desc = cleanDescription(match[1]);
      qty = parseQty(match[2]);
      unit = parseMoneyToPiastres(match[3]);
      total = parseMoneyToPiastres(match[4]);
      pattern = 'keywords';
    }
  }

  // Pattern C: Description  2  350.00  700.00
  if (!desc) {
    match = cleaned.match(
      new RegExp(`^(.+?)\\s+(${QTY_TOKEN})\\s+(${AMOUNT_TOKEN})\\s+(${AMOUNT_TOKEN})\\s*$`)
    );
    if (match && hasLetters(match[1])) {
      const possibleDesc = cleanDescription(match[1]);
      // Avoid date-like or invoice-like descriptions such as "2026-12".
      if (possibleDesc && !/^\d{1,4}[\/\-.]\d{1,2}/.test(possibleDesc)) {
        desc = possibleDesc;
        qty = parseQty(match[2]);
        unit = parseMoneyToPiastres(match[3]);
        total = parseMoneyToPiastres(match[4]);
        pattern = 'columns';
      }
    }
  }

  // Pattern D (RTL OCR order): 2  350.00  700.00  Description
  if (!desc) {
    match = cleaned.match(
      new RegExp(`^(${QTY_TOKEN})\\s+(${AMOUNT_TOKEN})\\s+(${AMOUNT_TOKEN})\\s+(.+)$`)
    );
    if (match && hasLetters(match[4])) {
      desc = cleanDescription(match[4]);
      qty = parseQty(match[1]);
      unit = parseMoneyToPiastres(match[2]);
      total = parseMoneyToPiastres(match[3]);
      pattern = 'columns-rtl';
    }
  }

  if (!desc || qty === null || unit === null || total === null) return null;
  if (charLength(desc) < 2 || charLength(desc) > 160) return null;
  if (unit < 0 || total < 0) return null;

  const expected = computeLineTotal(qty, unit);
  const uncertain = expected !== total;
  return {
    description: desc,
    quantity: qty,
    unitPrice: unit,
    lineTotal: total,
    uncertain,
    confidence: uncertain ? 0.48 : 0.82,
    pattern,
    lineIndex,
  };
}

function extractLineItems(lines) {
  const items = [];
  lines.forEach((line, index) => {
    const parsed = parseLineItemLine(line, index);
    if (parsed) items.push(parsed);
  });
  return items;
}

function extractSummary(lines) {
  const best = {
    subtotal: null,
    tax: null,
    discount: null,
    total: null,
  };

  lines.forEach((rawLine) => {
    const info = classifyReceiptLine(rawLine);
    if (!info || info.amount === null) return;
    if (info.type === 'total') {
      const amount = Math.abs(info.amount);
      if (!best.total || info.score > best.total.score || (info.score === best.total.score)) {
        best.total = { amount, score: info.score };
      }
      return;
    }
    if (info.type === 'subtotal') {
      best.subtotal = { amount: Math.abs(info.amount), score: info.score };
    } else if (info.type === 'tax') {
      best.tax = { amount: Math.abs(info.amount), score: info.score };
    } else if (info.type === 'discount') {
      best.discount = { amount: Math.abs(info.amount), score: info.score };
    }
  });

  return best;
}

/**
 * Parse OCR text into a structured, review-ready extraction.
 *
 * @param {string} text Raw OCR text.
 * @param {{confidence?: number, language?: string}} [meta]
 */
export function parseReceiptText(text, meta = {}) {
  const rawText = String(text ?? '').trim();
  const normalized = normalizeReceiptText(rawText);
  const lines = normalized ? normalized.split('\n') : [];

  const store = extractStoreName(lines);
  const invoice = extractInvoiceNumber(lines);
  const date = extractDate(lines);
  const parsedItems = extractLineItems(lines);
  const summary = extractSummary(lines);
  const ocrConfidence = Number.isFinite(meta.confidence) ? Math.max(0, Math.min(100, Math.round(meta.confidence))) : null;

  const lineItems = parsedItems.map((item) => ({
    description: item.description,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    lineTotal: item.lineTotal,
    uncertain: item.uncertain,
    confidence: item.confidence,
  }));

  const subtotal = summary.subtotal ? summary.subtotal.amount : null;
  const tax = summary.tax ? summary.tax.amount : null;
  const discount = summary.discount ? summary.discount.amount : null;
  const totalAmount = summary.total ? summary.total.amount : null;

  const warnings = [];
  const addWarning = (field, message, severity = 'warning') => {
    warnings.push({ field, message, severity });
  };

  if (!store.value) addWarning('storeName', 'Store name was not detected. Enter it from the invoice.');
  if (!invoice.value) addWarning('invoiceNumber', 'Invoice number was not detected. Enter it if one is printed on the invoice.', 'info');
  if (!date.value) addWarning('purchaseDate', 'Purchase date was not detected. Enter it from the invoice.');
  if (date.ambiguous) addWarning('purchaseDate', 'The date order is ambiguous. It was read as day/month/year — please verify it.');
  if (lineItems.length === 0) addWarning('lineItems', 'No line items were detected. Add each product, quantity, and price from the invoice.');

  lineItems.forEach((item, index) => {
    const expected = computeLineTotal(item.quantity, item.unitPrice);
    if (expected !== item.lineTotal) {
      addWarning(
        `lineItems.${index}`,
        `Line ${index + 1}: quantity × unit price equals ${formatPiastres(expected)}, but the line total reads ${formatPiastres(item.lineTotal)}.`
      );
    }
  });

  const allItemsConsistent = lineItems.length > 0 && lineItems.every((item) => !item.uncertain);
  const lineSum = lineItems.reduce((sum, item) => sum + (Number.isInteger(item.lineTotal) ? item.lineTotal : 0), 0);

  if (lineItems.length > 0 && allItemsConsistent && subtotal !== null && lineSum !== subtotal) {
    addWarning(
      'subtotal',
      `Line items sum to ${formatPiastres(lineSum)}, but the detected subtotal is ${formatPiastres(subtotal)}.`
    );
  }
  if (subtotal === null) addWarning('subtotal', 'Subtotal was not detected. Enter it from the invoice.');
  if (tax === null) addWarning('tax', 'VAT / tax was not detected. Enter 0 if the invoice shows no tax, or enter the printed amount.');
  if (discount === null) addWarning('discount', 'Discount was not detected. Enter 0 if there is no discount.', 'info');
  if (totalAmount === null) addWarning('totalAmount', 'Grand total was not detected. Enter it from the invoice.');

  if (subtotal !== null && tax !== null && discount !== null && totalAmount !== null) {
    const expectedTotal = subtotal + tax - discount;
    if (expectedTotal >= 0 && expectedTotal !== totalAmount) {
      addWarning(
        'totalAmount',
        `Subtotal + tax − discount equals ${formatPiastres(expectedTotal)}, but the detected grand total is ${formatPiastres(totalAmount)}.`
      );
    }
    if (expectedTotal < 0) {
      addWarning('discount', 'Discount is larger than subtotal plus tax. Check the amounts.');
    }
  }

  if (ocrConfidence !== null && ocrConfidence < 65) {
    addWarning('ocr', `OCR confidence is low (${ocrConfidence}%). Compare every field with the original invoice.`, 'warning');
  }

  const fieldConfidence = {
    storeName: store.confidence,
    invoiceNumber: invoice.confidence,
    // An ambiguous day/month order must always be flagged for the reviewer.
    purchaseDate: date.ambiguous ? Math.min(date.confidence, 0.58) : date.confidence,
    lineItems: lineItems.length
      ? allItemsConsistent
        ? 0.8
        : 0.5
      : 0,
    // The subtotal can only be trusted when every line is consistent and adds up.
    subtotal: !summary.subtotal ? 0 : allItemsConsistent && subtotal !== null && lineSum === subtotal ? 0.82 : 0.46,
    tax: summary.tax ? 0.82 : 0,
    discount: summary.discount ? 0.8 : 0,
    totalAmount: 0,
  };

  if (summary.total) {
    const base = summary.total.score >= 3 ? 0.86 : 0.62;
    if (subtotal !== null && tax !== null && discount !== null) {
      const expected = subtotal + tax - discount;
      fieldConfidence.totalAmount = expected >= 0 && expected === totalAmount ? base : 0.45;
    } else {
      // Without subtotal, tax, and discount the grand total cannot be checked.
      fieldConfidence.totalAmount = Math.min(base, 0.6);
    }
  }

  const uncertainFields = Object.entries(fieldConfidence)
    .filter(([, confidence]) => confidence < 0.7)
    .map(([field]) => field);

  // A missing tax or discount line can never validate the grand total.
  if (summary.total && (tax === null || discount === null) && !uncertainFields.includes('totalAmount')) {
    uncertainFields.push('totalAmount');
  }

  if (fieldConfidence.storeName > 0 && fieldConfidence.storeName < 0.7 && !uncertainFields.includes('storeName')) {
    uncertainFields.push('storeName');
  }

  return {
    storeName: store.value,
    invoiceNumber: invoice.value,
    date: date.value,
    lineItems,
    subtotal,
    tax,
    discount,
    totalAmount,
    currency: 'EGP',
    confidence: ocrConfidence,
    language: meta.language || 'eng',
    fieldConfidence,
    uncertainFields,
    warnings,
    rawText,
    normalizedText: normalized,
  };
}
