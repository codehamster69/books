import test from 'tape';
import { getNewLines, isStatementFile, keepNewLines } from '../downloads';
import type { DownloadedFile } from '../downloads';
import { parseStatement } from '../parseStatement';

const now = Date.parse('2026-06-30T12:00:00Z');
const file = (name: string, extra: Partial<DownloadedFile> = {}) => ({
  path: `/d/${name}`,
  name,
  size: 2000,
  modified: now - 86_400_000,
  ...extra,
});

test('isStatementFile', (t) => {
  t.ok(isStatementFile(file('statement.CSV'), now));
  t.ok(isStatementFile(file('acct.xlsx'), now));
  t.notOk(isStatementFile(file('photo.png'), now), 'not a sheet');
  t.notOk(isStatementFile(file('~$acct.xlsx'), now), 'Excel lock file');
  t.notOk(isStatementFile(file('a.csv', { size: 0 }), now), 'empty');
  t.notOk(
    isStatementFile(file('a.csv', { size: 50 * 1024 * 1024 }), now),
    'too big'
  );
  t.notOk(
    isStatementFile(file('a.csv', { modified: now - 90 * 86_400_000 }), now),
    'too old'
  );
  t.end();
});

test('getNewLines drops lines already saved, counting repeats', (t) => {
  const lines = [
    {
      date: '2026-06-01',
      amount: '-10.00',
      reference: '',
      description: 'SMS charges',
    },
    {
      date: '2026-06-01',
      amount: '-10',
      reference: '',
      description: 'SMS  Charges',
    },
    {
      date: '2026-06-02',
      amount: '500.00',
      reference: 'UPI/00123456',
      description: 'x',
    },
    {
      date: '2026-06-03',
      amount: '75.5',
      reference: 'NEFT99',
      description: 'y',
    },
  ];
  const saved = [
    {
      date: '2026-06-01T00:00:00.000Z',
      amount: -10,
      description: 'sms charges',
    },
    { date: '2026-06-02', amount: '500', reference: 'UPI-00123456' },
  ];
  t.deepEqual(
    getNewLines(lines, saved).map((l) => l.amount),
    ['-10', '75.5'],
    'one of two identical charges and the unseen line stay'
  );
  t.equal(getNewLines(lines, []).length, 4);
  t.end();
});

test('keepNewLines trims the period and balances', (t) => {
  const parsed = parseStatement([
    ['Txn Date', 'Description', 'Ref No', 'Withdrawal', 'Deposit', 'Balance'],
    ['03/06/2026', 'Rent', 'RENT003', '200.00', '', '1300.00'],
    ['02/06/2026', 'Salary', 'SAL002', '', '1000.00', '1500.00'],
    ['01/06/2026', 'Opening deposit', 'DEP001', '', '500.00', '500.00'],
  ]);
  t.equal(parsed.lines.length, 3, 'parsed');
  const saved = [{ date: '2026-06-01', amount: '500', reference: 'DEP001' }];
  const trimmed = keepNewLines(parsed, saved);
  t.deepEqual(
    trimmed.lines.map((l) => l.reference),
    ['SAL002', 'RENT003']
  );
  t.equal(trimmed.fromDate, '2026-06-02');
  t.equal(trimmed.toDate, '2026-06-03');
  t.equal(Number(trimmed.openingBalance), 500);
  t.equal(Number(trimmed.closingBalance), 1300);
  t.equal(keepNewLines(parsed, []), parsed, 'unchanged when all lines new');
  t.equal(keepNewLines(parsed, parsed.lines).lines.length, 0, 'all seen');
  t.end();
});
