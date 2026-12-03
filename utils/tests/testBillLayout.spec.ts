import test from 'tape';
import {
  getCopyLabels,
  getGstKind,
  getGstLine,
  getHsnSummary,
  getHsnSummaryTotal,
  getUpiUri,
  isValidUpiId,
} from '../billLayout';

test('GST accounts are classified by name', (t) => {
  t.equal(getGstKind('CGST'), 'cgst');
  t.equal(getGstKind('SGST'), 'sgst');
  t.equal(getGstKind('UTGST'), 'sgst');
  t.equal(getGstKind('IGST'), 'igst');
  t.equal(getGstKind('Compensation Cess'), 'cess');
  t.equal(getGstKind('Freight'), 'other');
  t.end();
});

test('intra-state line splits GST into CGST and SGST', (t) => {
  const line = getGstLine({
    hsnCode: '8471',
    taxable: 1000,
    taxes: [
      { account: 'CGST', rate: 9 },
      { account: 'SGST', rate: 9 },
    ],
  });
  t.equal(line.gstRate, 18);
  t.equal(line.cgst, 90);
  t.equal(line.sgst, 90);
  t.equal(line.igst, 0);
  t.equal(line.totalTax, 180);
  t.end();
});

test('cess is shown but not added to the GST rate', (t) => {
  const line = getGstLine({
    taxable: 200,
    taxes: [
      { account: 'IGST', rate: 28 },
      { account: 'Cess', rate: 12 },
    ],
  });
  t.equal(line.gstRate, 28);
  t.equal(line.igst, 56);
  t.equal(line.cess, 24);
  t.equal(line.totalTax, 80);
  t.end();
});

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test('HSN summary groups by HSN and rate without per-line rounding', (t) => {
  const lines = [
    getGstLine({
      hsnCode: '1001',
      taxable: 100.1,
      taxes: [{ account: 'IGST', rate: 5 }],
    }),
    getGstLine({
      hsnCode: '1001',
      taxable: 200.2,
      taxes: [{ account: 'IGST', rate: 5 }],
    }),
    getGstLine({
      hsnCode: '1001',
      taxable: 50,
      taxes: [{ account: 'IGST', rate: 12 }],
    }),
    getGstLine({ hsnCode: '9983', taxable: 10, taxes: [] }),
  ];
  const summary = getHsnSummary(lines);
  t.equal(summary.length, 3, 'same HSN at a different rate is its own row');
  t.ok(near(summary[0].taxable, 300.3));
  t.ok(near(summary[0].igst, 15.015), 'rounded only when printed');
  const total = getHsnSummaryTotal(summary);
  t.ok(near(total.taxable, 360.3));
  t.ok(near(total.igst, 21.015));
  t.end();
});

test('copy labels', (t) => {
  t.deepEqual(getCopyLabels('1'), ['']);
  t.deepEqual(getCopyLabels(undefined), ['']);
  t.deepEqual(getCopyLabels('2'), [
    'Original for Recipient',
    'Duplicate for Transporter',
  ]);
  t.deepEqual(getCopyLabels(3, 'Original\n\n  Office copy  '), [
    'Original',
    'Office copy',
    'Triplicate for Supplier',
  ]);
  t.equal(getCopyLabels(99).length, 5, 'capped');
  t.end();
});

test('UPI payment link', (t) => {
  t.ok(isValidUpiId('shop.name@okhdfcbank'));
  t.notOk(isValidUpiId('not an id'));
  t.equal(getUpiUri({ upiId: 'bad' }), '');
  t.equal(
    getUpiUri({
      upiId: 'shop@upi',
      payeeName: 'Sharma & Sons',
      amount: 1180,
      note: 'SINV-1001',
    }),
    'upi://pay?pa=shop@upi&pn=Sharma%20%26%20Sons&am=1180.00&cu=INR&tn=SINV-1001'
  );
  t.equal(
    getUpiUri({ upiId: 'shop@upi' }),
    'upi://pay?pa=shop@upi&cu=INR',
    'no amount when unknown'
  );
  t.end();
});
