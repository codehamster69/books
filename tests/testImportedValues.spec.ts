import { DateTime } from 'luxon';
import test from 'tape';
import { normaliseImported } from 'utils/importedValues';

test('dates as people type them, day first', (t) => {
  const cases: [string, string | null][] = [
    ['2026-12-23', '2026-12-23'],
    ['23/12/2026', '2026-12-23'],
    ['3/4/26', '2026-04-03'],
    ['03-04-2026', '2026-04-03'],
    ['23.12.2026', '2026-12-23'],
    ['23-Dec-2026', '2026-12-23'],
    ['23 December 2026', '2026-12-23'],
    ['12/23/2026', null],
    ['tomorrow', null],
  ];
  for (const [typed, day] of cases) {
    t.equal(normaliseImported(typed, 'Date'), day, typed);
  }

  for (const typed of ['2026-12-23 01:25:47', '23/12/2026 1:25:47 AM']) {
    const value = normaliseImported(typed, 'Datetime') as string;
    t.equal(
      DateTime.fromISO(value).toFormat('yyyy-MM-dd HH:mm:ss'),
      '2026-12-23 01:25:47',
      typed
    );
  }
  t.end();
});

test('numbers and yes or no', (t) => {
  t.equal(normaliseImported('₹ 1,25,000.50', 'Currency'), '125000.50');
  t.equal(normaliseImported('Rs. 90', 'Currency'), '90');
  t.equal(normaliseImported('-1,200', 'Float'), '-1200');
  t.equal(normaliseImported('ten', 'Int'), null, 'not silently zero');
  t.equal(normaliseImported('Yes', 'Check'), '1');
  t.equal(normaliseImported('no', 'Check'), '0');
  t.equal(normaliseImported('perhaps', 'Check'), null);
  t.equal(normaliseImported('A, B', 'Data'), 'A, B', 'text untouched');
  t.end();
});
