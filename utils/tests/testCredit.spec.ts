import test from 'tape';
import {
  getCreditLimitExcess,
  getDaysOverdue,
  getDueDate,
  getOverdueInterest,
} from '../credit';

test('getDueDate adds credit days across month and year ends', (t) => {
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  t.equal(iso(getDueDate(new Date(2026, 0, 31), 30)), '2026-03-02');
  t.equal(iso(getDueDate(new Date(2026, 11, 15, 18, 30), 30)), '2027-01-14');
  t.equal(iso(getDueDate(new Date(2024, 1, 28), 1)), '2024-02-29');
  t.equal(iso(getDueDate(new Date(2026, 4, 5), 0)), '2026-05-05');
  t.equal(iso(getDueDate(new Date(2026, 4, 5), -3)), '2026-05-05');
  t.end();
});

test('getDaysOverdue counts whole days and never goes negative', (t) => {
  t.equal(getDaysOverdue('2026-01-01', '2026-01-31'), 30);
  t.equal(getDaysOverdue('2026-02-01', '2026-03-01'), 28);
  t.equal(getDaysOverdue('2026-03-01', '2026-03-01'), 0);
  t.equal(getDaysOverdue('2026-03-10', '2026-03-01'), 0);
  t.end();
});

test('getOverdueInterest is simple interest over 365 days', (t) => {
  // 1,00,000 at 18% for 73 days = 3,600
  t.equal(getOverdueInterest(100000, 18, 73), 3600);
  t.equal(getOverdueInterest(100000, 0, 73), 0);
  t.equal(getOverdueInterest(100000, 18, 0), 0);
  t.equal(getOverdueInterest(-500, 18, 10), 0);
  t.end();
});

test('getCreditLimitExcess', (t) => {
  t.equal(getCreditLimitExcess(0, 90000, 50000), 0, 'no limit');
  t.equal(getCreditLimitExcess(100000, 40000, 60000), 0, 'exactly at limit');
  t.equal(getCreditLimitExcess(100000, 40000, 60001), 1);
  t.equal(getCreditLimitExcess(100000, -20000, 110000), 0, 'advance counts');
  t.end();
});
