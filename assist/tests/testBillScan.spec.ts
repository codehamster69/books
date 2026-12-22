import test from 'tape';
import {
  findGstins,
  gstinCheckChar,
  isValidGstin,
  repairGstin,
} from '../common/gstin';
import {
  amountsInLine,
  normalizeSpokenNumbers,
  parseAmount,
} from '../common/numbers';
import { parseBillQr, parseEInvoiceQr } from '../billScan/einvoiceQr';
import { extractBillFields, findDates } from '../billScan/extractFields';

const seller = '27AAPFU0939F1ZV';
const buyer = `29AAACR5055K1Z${gstinCheckChar('29AAACR5055K1Z')}`;

function b64url(value: string) {
  return Buffer.from(value).toString('base64url');
}

test('GSTIN checksum and OCR repair', (t) => {
  t.ok(isValidGstin(seller), 'known GSTIN is valid');
  t.ok(isValidGstin(buyer), 'generated GSTIN is valid');
  t.notOk(isValidGstin('27AAPFU0939F1ZW'), 'wrong check character');
  t.equal(repairGstin('27AAPFUO939F1ZV'), seller, 'O read for 0 in digit slot');
  t.equal(repairGstin('2TAAPFU0939F1ZV'), seller, 'T read for 7');
  t.equal(repairGstin('27AAPFU0939F12V'), seller, '2 read for Z');
  t.equal(
    repairGstin('27AAPFU0939F1ZX'),
    null,
    'repair never invents a checksum'
  );
  t.deepEqual(
    findGstins(`GSTIN: ${seller}\nGSTIN/UIN 29AAACR 5055K1Z${buyer[14]}`),
    [seller, buyer],
    'finds GSTINs, including one split by OCR'
  );
  t.deepEqual(findGstins(`GSTIN${seller}`), [seller], 'label glued on');
  // Real Tesseract output from the sample bills: the Z read twice
  t.deepEqual(
    findGstins('GSTIN: 320ZWP06297K1Z2Z'),
    ['32OZWPO6297K1ZZ'],
    'doubled Z with O read as 0'
  );
  t.deepEqual(
    findGstins('GSTIN: 27AAKCS4321 M1zZ1'),
    ['27AAKCS4321M1Z1'],
    'doubled Z split by a space'
  );
  t.equal(
    repairGstin('27AAPFU0939F1ZVV'),
    null,
    'other 16-char noise is not repaired'
  );
  t.end();
});

test('amounts and spoken numbers', (t) => {
  t.equal(parseAmount('1,23,456.78'), 123456.78);
  t.equal(parseAmount('Rs. 450/-'), 450);
  t.deepEqual(amountsInLine('CGST @ 9% 1,350.00'), [1350]);
  t.deepEqual(amountsInLine('Total 2 15,930.00'), [2, 15930]);
  t.equal(
    normalizeSpokenNumbers('ten bags at three hundred fifty'),
    '10 bags at 350'
  );
  t.equal(normalizeSpokenNumbers('two lakh fifty thousand'), '250000');
  t.equal(normalizeSpokenNumbers('5k'), '5000');
  t.equal(normalizeSpokenNumbers('twenty five boxes'), '25 boxes');
  t.equal(normalizeSpokenNumbers('two thousand and five'), '2005');
  t.equal(
    normalizeSpokenNumbers('at 350 and 20 bags'),
    'at 350 and 20 bags',
    'and between digits does not add'
  );
  t.equal(normalizeSpokenNumbers('a bag of cement'), 'a bag of cement');
  t.equal(normalizeSpokenNumbers('a hundred'), '100');
  t.end();
});

const qrData = {
  SellerGstin: seller,
  BuyerGstin: buyer,
  DocNo: 'INV/2026/0451',
  DocTyp: 'INV',
  DocDt: '25/03/2026',
  TotInvVal: 15930,
  ItemCnt: 2,
  MainHsnCode: '25232930',
  Irn: 'a'.repeat(64),
  IrnDt: '2026-03-25 11:02:00',
};

test('e-invoice signed QR', (t) => {
  const jwt = [
    b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
    b64url(JSON.stringify({ data: JSON.stringify(qrData), iss: 'NIC' })),
    'signature',
  ].join('.');
  const parsed = parseEInvoiceQr(jwt);
  t.deepEqual(parsed, {
    kind: 'einvoice',
    sellerGstin: seller,
    buyerGstin: buyer,
    docNo: 'INV/2026/0451',
    docType: 'INV',
    docDate: '2026-03-25',
    totalValue: 15930,
    itemCount: 2,
    mainHsnCode: '25232930',
    irn: 'a'.repeat(64),
    irnDate: '2026-03-25 11:02:00',
    signatureChecked: false,
  });
  t.equal(
    parseEInvoiceQr(JSON.stringify(qrData))?.docNo,
    'INV/2026/0451',
    'plain JSON QR'
  );
  t.equal(
    parseEInvoiceQr('https://example.com'),
    null,
    'other QR codes are ignored'
  );
  t.equal(parseEInvoiceQr('a.b.c'), null, 'malformed JWT');
  const upi = parseBillQr(
    'upi://pay?pa=shop@okaxis&pn=Gupta%20Stores&am=499.00'
  );
  t.deepEqual(upi && upi.kind === 'upi' ? [upi.payeeName, upi.amount] : null, [
    'Gupta Stores',
    499,
  ]);
  t.end();
});

test('dates on bills are read day first', (t) => {
  t.deepEqual(findDates('Dated 05/04/2026'), ['2026-04-05']);
  t.deepEqual(findDates('Date: 5-Apr-26'), ['2026-04-05']);
  t.deepEqual(findDates('31.02.2026 is not a date'), []);
  t.end();
});

const ocrText = `
SHARMA CEMENT AGENCIES
12, Station Road, Pune
GSTIN: 27AAPFUO939F1ZV
TAX INVOICE
Invoice No: SCA/451        Dated: 25-03-2026
Buyer: Rohan Traders  GSTIN ${buyer}
Sl Description        HSN      Qty   Rate    Amount
1  OPC Cement 53     2523     30    450.00  13,500.00
Taxable Value                               13,500.00
IGST @ 18%                                   2,430.00
Grand Total                                 15,930.00
`;

test('bill fields from OCR text', (t) => {
  const bill = extractBillFields(ocrText, buyer);
  t.equal(bill.sellerGstin, seller, 'seller GSTIN repaired from OCR');
  t.equal(bill.buyerGstin, buyer);
  t.equal(bill.invoiceNo, 'SCA/451');
  t.equal(bill.date, '2026-03-25');
  t.equal(bill.sellerName, 'SHARMA CEMENT AGENCIES');
  t.equal(bill.taxableValue, 13500);
  t.equal(bill.igst, 2430);
  t.equal(bill.cgst, null);
  t.equal(bill.total, 15930);
  t.deepEqual(bill.taxRates, [18]);
  t.deepEqual(bill.warnings, []);

  t.equal(
    extractBillFields(
      ocrText.replace(
        'SHARMA CEMENT AGENCIES',
        'SHARMA CEMENT AGENCIES ‘dBi iin ay'
      )
    ).sellerName,
    'SHARMA CEMENT AGENCIES',
    'drops QR specks read on the name line'
  );
  t.equal(
    extractBillFields(
      ocrText.replace('SHARMA CEMENT AGENCIES', 'Sharma Cement Agencies ~~ ¥')
    ).sellerName,
    'Sharma Cement Agencies'
  );

  const wrong = extractBillFields(
    ocrText.replace('15,930.00', '16,930.00'),
    buyer
  );
  t.ok(
    wrong.warnings.some((w) => w.includes('does not match')),
    'flags totals that do not add up'
  );
  t.end();
});

test('reads a bill printed by Ledra', (t) => {
  const bill = extractBillFields(
    [
      'Sharma Traders',
      'GSTIN:  27AAPFU0939F1ZV · Maharashtra (27)',
      'Tax Invoice',
      'Bill To',
      'Number  SINV-1010',
      'Acme Inc  Date  Dec 23, 2026',
      'Subtotal  ₹ 100.00',
      'Grand Total  ₹ 118.00',
    ].join('\n')
  );
  t.equal(bill.invoiceNo, 'SINV-1010');
  t.equal(bill.date, '2026-12-23');
  t.equal(bill.total, 118);
  t.end();
});
