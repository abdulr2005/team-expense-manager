import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyReceiptLine,
  normalizeReceiptText,
  parseMoneyToPiastres,
  parseReceiptText,
} from '../js/ocr-parser.js';

const ENGLISH_RECEIPT = `
RAM ELECTRONICS
TAX INVOICE
Invoice No: RE-20481
Date: 28/11/2026
Arduino Uno R3        2   620.00   1,240.00
Ultrasonic Sensor     4   175.00     700.00
Jumper Wires 120pcs   1   185.00     185.00
Subtotal                               2,125.00
VAT 14%                                  297.50
Discount                                   0.00
Grand Total                            2,422.50
Cash                                   2,500.00
Change                                    77.50
Thank you for shopping with us
`;

const ARABIC_RECEIPT = `
مؤسسة النور للإلكترونيات
فاتورة ضريبية
رقم الفاتورة: ٤٥٧٨
التاريخ: ٢٠٢٦/١٢/٠٥
كابل شحن           ٢    ٧٥٫٠٠    ١٥٠٫٠٠
محول طاقة          ١   ٣٢٠٫٠٠    ٣٢٠٫٠٠
المجموع الفرعي                 ٤٧٠٫٠٠
ضريبة القيمة المضافة ١٤٪        ٦٥٫٨٠
الخصم                           ٠٫٠٠
الإجمالي                       ٥٣٥٫٨٠
`;

test('parseMoneyToPiastres handles common receipt number formats', () => {
  assert.equal(parseMoneyToPiastres('1,240.00'), 124000);
  assert.equal(parseMoneyToPiastres('1.240,50'), 124050);
  assert.equal(parseMoneyToPiastres('12,50'), 1250);
  assert.equal(parseMoneyToPiastres('1,234'), 123400);
  assert.equal(parseMoneyToPiastres('0.750'), 75);
  assert.equal(parseMoneyToPiastres('EGP 2,422.50'), 242250);
  assert.equal(parseMoneyToPiastres('٢٤٢٢٫٥٠'), 242250);
  assert.equal(parseMoneyToPiastres('-50.00'), -5000);
  assert.equal(parseMoneyToPiastres('abc'), null);
  assert.equal(parseMoneyToPiastres(''), null);
});

test('normalizeReceiptText converts Arabic digits and separators and trims lines', () => {
  const out = normalizeReceiptText('  الإجمالي\t٥٣٥٫٨٠  \r\n\r\n  الخصم ٠٫٠٠ ');
  assert.equal(out, 'الإجمالي 535.80\nالخصم 0.00');
});

test('classifyReceiptLine distinguishes summary rows', () => {
  assert.equal(classifyReceiptLine('Subtotal 2,125.00').type, 'subtotal');
  assert.equal(classifyReceiptLine('Grand Total 2,422.50').type, 'total');
  assert.equal(classifyReceiptLine('Total (incl. VAT 14%) 2,422.50').type, 'total');
  assert.equal(classifyReceiptLine('VAT 14% 297.50').type, 'tax');
  assert.equal(classifyReceiptLine('Total VAT 297.50').type, 'tax');
  assert.equal(classifyReceiptLine('Discount 50.00').type, 'discount');
  assert.equal(classifyReceiptLine('Total Discount 50.00').type, 'discount');
  assert.equal(classifyReceiptLine('Total 2,422.50').type, 'total');
  assert.equal(classifyReceiptLine('Total items 4'), null);
  assert.equal(classifyReceiptLine('VAT No: 123-456-789'), null);
  assert.equal(classifyReceiptLine('المجموع الفرعي 470.00').type, 'subtotal');
  assert.equal(classifyReceiptLine('الإجمالي 535.80').type, 'total');
  assert.equal(classifyReceiptLine('ضريبة القيمة المضافة 14% 65.80').type, 'tax');
  assert.equal(classifyReceiptLine('الخصم 0.00').type, 'discount');
});

test('parses a clean English receipt into integer piastres', () => {
  const result = parseReceiptText(ENGLISH_RECEIPT, { confidence: 91, language: 'eng' });
  assert.equal(result.storeName, 'RAM ELECTRONICS');
  assert.equal(result.invoiceNumber, 'RE-20481');
  assert.equal(result.date, '2026-11-28');
  assert.equal(result.lineItems.length, 3);
  assert.deepEqual(result.lineItems[0], {
    description: 'Arduino Uno R3',
    quantity: 2,
    unitPrice: 62000,
    lineTotal: 124000,
    uncertain: false,
    confidence: 0.82,
  });
  assert.equal(result.lineItems[1].description, 'Ultrasonic Sensor');
  assert.equal(result.lineItems[2].description, 'Jumper Wires 120pcs');
  assert.equal(result.subtotal, 212500);
  assert.equal(result.tax, 29750);
  assert.equal(result.discount, 0);
  assert.equal(result.totalAmount, 242250);
  assert.equal(result.confidence, 91);
  assert.equal(result.warnings.some((w) => w.field.startsWith('lineItems.')), false);
  assert.equal(result.warnings.some((w) => w.field === 'totalAmount'), false);
});

test('parses an Arabic receipt with Arabic-Indic digits', () => {
  const result = parseReceiptText(ARABIC_RECEIPT, { confidence: 84, language: 'ara' });
  assert.equal(result.storeName, 'مؤسسة النور للإلكترونيات');
  assert.equal(result.invoiceNumber, '4578');
  assert.equal(result.date, '2026-12-05');
  assert.equal(result.lineItems.length, 2);
  assert.equal(result.lineItems[0].description, 'كابل شحن');
  assert.equal(result.lineItems[0].quantity, 2);
  assert.equal(result.lineItems[0].unitPrice, 7500);
  assert.equal(result.lineItems[0].lineTotal, 15000);
  assert.equal(result.lineItems[1].description, 'محول طاقة');
  assert.equal(result.lineItems[1].quantity, 1);
  assert.equal(result.lineItems[1].lineTotal, 32000);
  assert.equal(result.subtotal, 47000);
  assert.equal(result.tax, 6580);
  assert.equal(result.discount, 0);
  assert.equal(result.totalAmount, 53580);
});

test('does not invent missing tax, discount, invoice number, or store name', () => {
  const text = `
Date: 05/06/2026
Milk 2 25.00 50.00
Bread 3 10.00 35.00
Subtotal 85.00
Total 90.00
`;
  const result = parseReceiptText(text, { confidence: 52 });
  assert.equal(result.storeName, null);
  assert.equal(result.invoiceNumber, null);
  assert.equal(result.date, '2026-06-05'); // day-first default, flagged ambiguous
  assert.equal(result.tax, null);
  assert.equal(result.discount, null);
  assert.equal(result.subtotal, 8500);
  assert.equal(result.totalAmount, 9000);
  assert.equal(result.lineItems.length, 2);
  assert.equal(result.lineItems[1].unitPrice, 1000);
  assert.equal(result.lineItems[1].lineTotal, 3500);
  assert.equal(result.lineItems[1].uncertain, true);
  assert.ok(result.warnings.some((w) => w.field === 'storeName'));
  assert.ok(result.warnings.some((w) => w.field === 'invoiceNumber'));
  assert.ok(result.warnings.some((w) => w.field === 'tax'));
  assert.ok(result.warnings.some((w) => w.field === 'discount'));
  assert.ok(result.warnings.some((w) => w.field === 'purchaseDate' && /ambiguous/i.test(w.message)));
  assert.ok(result.warnings.some((w) => w.field === 'lineItems.1' && /Line 2/.test(w.message)));
  assert.equal(result.fieldConfidence.lineItems, 0.5);
  assert.ok(result.warnings.some((w) => w.field === 'ocr' && /52%/.test(w.message)));
  assert.deepEqual(
    result.uncertainFields.sort(),
    ['discount', 'invoiceNumber', 'lineItems', 'purchaseDate', 'storeName', 'subtotal', 'tax', 'totalAmount'].sort()
  );
});

test('parses multiplication-style items, dates, and prefixed invoice numbers', () => {
  const text = `
CAIRO COMPONENTS LLC
INV-77821
12 December 2026
2 x 350.00 = 700.00 Servo Motor
1 x 1,250.00 = 1,250.00 Power Supply
Sub-total 1,950.00
Tax 0.00
Total Due EGP 1,950.00
`;
  const result = parseReceiptText(text, { confidence: 88 });
  // Multiplication form has the description after the numbers in this sample.
  assert.equal(result.storeName, 'CAIRO COMPONENTS LLC');
  assert.equal(result.invoiceNumber, 'INV-77821');
  assert.equal(result.date, '2026-12-12');
  assert.equal(result.lineItems.length, 2);
  assert.equal(result.lineItems[0].description, 'Servo Motor');
  assert.equal(result.lineItems[0].quantity, 2);
  assert.equal(result.lineItems[0].unitPrice, 35000);
  assert.equal(result.lineItems[0].lineTotal, 70000);
  assert.equal(result.lineItems[1].description, 'Power Supply');
  assert.equal(result.lineItems[1].lineTotal, 125000);
  assert.equal(result.subtotal, 195000);
  assert.equal(result.tax, 0);
  assert.equal(result.totalAmount, 195000);
});

test('handles ISO dates, "qty x unit total" forms, and total incl. VAT lines', () => {
  const text = `
NILE SENSORS
INVOICE # NS-9921
Date: 2026-12-02
DHT22 sensor 3 x 220.00 660.00
BMP280 module 2 x 180.00 360.00
Subtotal 1,020.00
Total (incl. VAT) 1,020.00
`;
  const result = parseReceiptText(text, { confidence: 90 });
  assert.equal(result.invoiceNumber, 'NS-9921');
  assert.equal(result.date, '2026-12-02');
  assert.equal(result.lineItems.length, 2);
  assert.equal(result.lineItems[0].description, 'DHT22 sensor');
  assert.equal(result.lineItems[0].lineTotal, 66000);
  assert.equal(result.lineItems[1].unitPrice, 18000);
  assert.equal(result.totalAmount, 102000);
  assert.equal(result.tax, null);
});

test('flags inconsistent totals and percentage-only values', () => {
  const text = `
ALPHA SHOP
Invoice No: 55
Date: 01/12/2026
Item A 1 100.00 100.00
Item B 1 200.00 200.00
Subtotal 310.00
VAT 14%
Discount 0.00
Grand Total 320.00
`;
  const result = parseReceiptText(text);
  assert.equal(result.lineItems.length, 2);
  assert.equal(result.subtotal, 31000);
  assert.equal(result.tax, null);
  assert.equal(result.totalAmount, 32000);
  assert.ok(result.warnings.some((w) => /Line items sum to EGP 300\.00, but the detected subtotal is EGP 310\.00/.test(w.message)));
  assert.equal(result.lineItems[0].unitPrice, 10000);
});
