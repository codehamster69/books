import test from 'tape';
import { getPlainTextBill, toAscii, wrap } from '../plainTextBill';

const values = {
  print: {
    companyName: 'Sharma Traders',
    gstin: '27AAPFU0939F1ZV',
    companyState: 'Maharashtra',
    companyStateCode: '27',
    showColHsn: 'True',
    showColGstRate: 'True',
    showHsnSummary: 'True',
    bankLines: [{ label: 'IFSC', value: 'HDFC0001234' }],
    declaration: 'We declare that this invoice shows the actual price.',
  },
  doc: {
    entryType: 'SalesInvoice',
    name: 'SINV-1001',
    date: 'Dec 3, 2026',
    party: 'Gupta Stores',
    items: [
      {
        item: 'Basmati Rice 25 kg bag premium quality long grain',
        hsnCode: '1006',
        qty: '2.00',
        unit: 'Bag',
        rate: '₹ 1,500.00',
        amount: '₹ 3,000.00',
      },
    ],
    gstLines: [{ gstRate: '5%', taxable: '₹ 3,000.00' }],
    netTotal: '₹ 3,000.00',
    taxes: [
      { account: 'CGST', amount: '₹ 75.00' },
      { account: 'SGST', amount: '₹ 75.00' },
    ],
    grandTotal: '₹ 3,150.00',
    grandTotalInWords: 'Three Thousand One Hundred And Fifty only',
    hasCgst: true,
    hsnSummary: [
      {
        hsnCode: '1006',
        gstRate: '5%',
        taxable: '₹ 3,000.00',
        cgst: '₹ 75.00',
        sgst: '₹ 75.00',
        totalTax: '₹ 150.00',
      },
    ],
    hsnTotal: {
      taxable: '₹ 3,000.00',
      cgst: '₹ 75.00',
      sgst: '₹ 75.00',
      totalTax: '₹ 150.00',
    },
  },
};

test('ascii only, rupee sign becomes Rs.', (t) => {
  t.equal(toAscii('₹ 1,500.00 · “ok”'), 'Rs.1,500.00 - "ok"');
  t.deepEqual(wrap('aaa bbb ccc', 7), ['aaa bbb', 'ccc']);
  t.deepEqual(
    wrap('abcdefghij', 4),
    ['abcd', 'efgh', 'ij', ''].slice(0, 3).concat([''])
  );
  t.end();
});

for (const width of [80, 136]) {
  test(`${width}-column bill fits the paper`, (t) => {
    const text = getPlainTextBill(values, { width, topMargin: 2 });
    const lines = text.split('\n');
    t.ok(
      lines.every((l) => l.length <= width),
      'no line is wider than the paper'
    );
    t.ok(/^[\x20-\x7E\n]*$/.test(text), 'ascii only');
    t.equal(lines[0], '', 'top margin');
    t.ok(text.includes('TAX INVOICE'));
    t.ok(text.includes('SINV-1001'));
    t.ok(text.includes('GRAND TOTAL'));
    t.ok(text.includes('Rs.3,150.00'), 'totals keep the currency');
    t.ok(text.includes(' 1,500.00 '), 'table cells drop it to fit');
    t.ok(text.includes('1006'));
    t.ok(text.includes('premium'), 'long item names wrap instead of being cut');
    t.ok(text.includes('IFSC: HDFC0001234'));
    t.end();
  });
}

test('pre-printed stationery skips the company header', (t) => {
  const text = getPlainTextBill({
    ...values,
    print: { ...values.print, headerStyle: 'Pre-printed' },
  });
  t.notOk(text.startsWith('                         SHARMA TRADERS'));
  t.equal(text.indexOf('GSTIN: 27AAPFU0939F1ZV'), -1);
  t.end();
});
