import { Doc } from 'fyo/model/doc';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import meta from '../meta.json';
import {
  getActiveGstRates,
  getComplianceStatus,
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

test('compliance review date drives the stale-rules warning', (t) => {
  const data = { lastReviewed: '2026-12-03', staleAfterDays: 60 };
  t.deepEqual(getComplianceStatus('2026-12-03', data), {
    lastReviewed: '2026-12-03',
    daysSinceReview: 0,
    staleAfterDays: 60,
    isStale: false,
  });
  t.notOk(getComplianceStatus('2027-02-01', data).isStale, 'day 60 is fine');
  t.ok(getComplianceStatus('2027-02-02', data).isStale, 'day 61 is stale');
  t.equal(
    getComplianceStatus('2027-02-02T10:30:00', data).daysSinceReview,
    61,
    'accepts a timestamp'
  );
  t.equal(
    getComplianceStatus('2026-11-01', data).daysSinceReview,
    0,
    'a clock behind the review date is not negative'
  );
  t.match(
    meta.lastReviewed,
    /^\d{4}-\d{2}-\d{2}$/,
    'meta.json has a review date'
  );
  t.ok(meta.staleAfterDays > 0);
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
