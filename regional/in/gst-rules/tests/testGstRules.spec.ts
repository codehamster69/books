import { Doc } from 'fyo/model/doc';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  getActiveGstRates,
  getStateCode,
  getStateName,
  validateGstRules,
} from '..';

test('bundled GST rules pass validation', (t) => {
  t.deepEqual(validateGstRules(), []);
  t.end();
});

test('GST slabs on either side of the September 2025 change', (t) => {
  const active = (date: string) =>
    getActiveGstRates(date)
      .map(({ rate }) => rate)
      .sort((a, b) => a - b);
  t.deepEqual(active('2025-09-21'), [0, 0.1, 0.25, 1.5, 3, 5, 12, 18, 28]);
  t.deepEqual(active('2025-09-22'), [0, 0.1, 0.25, 1.5, 3, 5, 18, 28, 40]);
  t.notOk(active('2017-10-22').includes(0.1));
  t.ok(active('2017-10-23').includes(0.1));
  t.end();
});

test('GST state names and two-digit codes round trip', (t) => {
  for (const [code, name] of [
    ['01', 'Jammu and Kashmir'],
    ['22', 'Chhattisgarh'],
    ['96', 'Other Country'],
    ['97', 'Other Territory'],
  ]) {
    t.equal(getStateName(code), name);
    t.equal(getStateCode(name), code);
  }
  t.equal(getStateCode('Unknown'), undefined);
  t.equal(getStateName('99'), undefined);
  t.end();
});

test('GST rule validation flags invalid edits', (t) => {
  const slab = {
    rate: 12,
    effectiveFrom: '2017-07-01',
    effectiveTo: '2025-09-21',
    note: '',
  };
  for (const invalid of [
    { ...slab, rate: '12' },
    { ...slab, effectiveFrom: '2025-02-30' },
    { ...slab, effectiveTo: '2017-06-30' },
    { ...slab, note: null },
  ]) {
    t.ok(validateGstRules([invalid]).length);
  }
  t.ok(
    validateGstRules([
      slab,
      { ...slab, effectiveFrom: '2025-09-21', effectiveTo: null },
    ]).length,
    'sharing one day is an overlap'
  );
  t.ok(validateGstRules([slab], { '1': 'Invalid code' }).length);
  t.end();
});

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

test('India setup creates current and historical GST templates', async (t) => {
  t.notOk(await fyo.db.exists('Tax', 'GST-6'), 'no 6% slab');
  for (const name of [
    'GST-12',
    'GST-28',
    'GST-0.1',
    'GST-1.5',
    'Exempt-GST-0',
    'Exempt-IGST-0',
  ]) {
    t.ok(await fyo.db.exists('Tax', name), name);
  }

  for (const [name, expected] of [
    [
      'GST-40',
      [
        ['CGST', 20],
        ['SGST', 20],
      ],
    ],
    ['IGST-40', [['IGST', 40]]],
  ] as const) {
    const tax = await fyo.doc.getDoc('Tax', name);
    const details = tax.get('details') as Doc[];
    t.deepEqual(
      details.map((row) => [row.account, row.rate]),
      expected,
      name
    );
  }
});

closeTestFyo(fyo, __filename);
