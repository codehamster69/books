import test from 'tape';
import { matchStatement, normalizeReference } from '../matchStatement';
import type { BookEntry } from '../matchStatement';
import {
  detectColumns,
  parseStatement,
  parseStatementAmount,
  parseStatementDate,
} from '../parseStatement';

import { unitsFromDecimal, unitsToDecimal } from 'utils/exactMoney';

const d = (value: string) => unitsToDecimal(unitsFromDecimal(value));

test('statement dates are read day first in the formats banks print', (t) => {
  t.equal(parseStatementDate('05/04/2024'), '2024-04-05');
  t.equal(parseStatementDate('5-4-24'), '2024-04-05');
  t.equal(parseStatementDate('05.04.2024'), '2024-04-05');
  t.equal(parseStatementDate('05-Apr-2024'), '2024-04-05');
  t.equal(parseStatementDate('5 Sept 2024'), '2024-09-05');
  t.equal(parseStatementDate('05 Apr 24 10:31'), '2024-04-05');
  t.equal(parseStatementDate('2024-04-05'), '2024-04-05');
  t.equal(parseStatementDate('2024-04-05T00:00:00.000Z'), '2024-04-05');
  t.equal(parseStatementDate('31/02/2024'), undefined, 'impossible date');
  t.equal(parseStatementDate('Opening Balance'), undefined);
  t.end();
});

test('statement amounts keep every paisa and read markers', (t) => {
  t.equal(parseStatementAmount('1,23,456.78')?.value, '123456.78000000000');
  t.equal(parseStatementAmount('₹ 500')?.value, '500.00000000000');
  t.equal(parseStatementAmount('(250.50)')?.value, '-250.50000000000');
  t.deepEqual(parseStatementAmount('1,000.00 Dr'), {
    value: '1000.00000000000',
    marker: 'dr',
  });
  t.equal(parseStatementAmount('500.00Cr')?.marker, 'cr');
  t.equal(parseStatementAmount('-12')?.value, '-12.00000000000');
  t.equal(parseStatementAmount(''), undefined);
  t.equal(parseStatementAmount('-'), undefined);
  t.equal(parseStatementAmount('abc'), undefined);
  t.end();
});

test('header detection needs a date and an amount', (t) => {
  t.deepEqual(
    detectColumns([
      'Date',
      'Narration',
      'Chq./Ref.No.',
      'Value Dt',
      'Withdrawal Amt.',
      'Deposit Amt.',
      'Closing Balance',
    ]),
    {
      date: 0,
      description: 1,
      reference: 2,
      withdrawal: 4,
      deposit: 5,
      balance: 6,
    }
  );
  t.equal(detectColumns(['Date', 'Narration', 'Balance']), undefined);
  t.equal(detectColumns(['Account No', '50100012345678']), undefined);
  t.end();
});

test('withdrawal and deposit columns below a preamble, with footer rows', (t) => {
  const parsed = parseStatement([
    ['HDFC BANK Ltd.'],
    ['Account No', '50100012345678'],
    [],
    [
      'Date',
      'Narration',
      'Chq./Ref.No.',
      'Value Dt',
      'Withdrawal Amt.',
      'Deposit Amt.',
      'Closing Balance',
    ],
    [
      '01/04/24',
      'NEFT CR-ACME TRADERS',
      'N091240012345',
      '01/04/24',
      '',
      '10,000.00',
      '15,000.00',
    ],
    [
      '02/04/24',
      'CHQ PAID-000123-SHARMA',
      '000123',
      '02/04/24',
      '2,500.50',
      '',
      '12,499.50',
    ],
    ['03/04/24', 'BANK CHARGES', '', '03/04/24', '0.10', '', '12,499.40'],
    ['', '', '', '', '', '', ''],
    ['STATEMENT SUMMARY :-'],
  ]);

  t.equal(parsed.headerRow, 3);
  t.deepEqual(
    parsed.lines.map(({ row, date, amount, reference }) => [
      row,
      date,
      amount,
      reference,
    ]),
    [
      [5, '2024-04-01', '10000.00000000000', 'N091240012345'],
      [6, '2024-04-02', '-2500.50000000000', '000123'],
      [7, '2024-04-03', '-0.10000000000', ''],
    ]
  );
  t.equal(parsed.openingBalance, '5000.00000000000');
  t.equal(parsed.closingBalance, '12499.40000000000');
  t.equal(parsed.fromDate, '2024-04-01');
  t.equal(parsed.toDate, '2024-04-03');
  t.deepEqual(parsed.warnings, []);
  t.end();
});

test('a newest-first statement with Dr/Cr column is put in date order', (t) => {
  const parsed = parseStatement([
    ['Txn Date', 'Description', 'Amount', 'Dr/Cr', 'Balance'],
    ['03-Apr-2024', 'UPI/RENT', '700.00', 'DR', '1,300.00 Cr'],
    ['02-Apr-2024', 'IMPS/SALARY', '1,000.00', 'CR', '2,000.00 Cr'],
    ['01-Apr-2024', 'ATM WDL', '100.00', 'DR', '1,000.00 Cr'],
  ]);
  t.deepEqual(
    parsed.lines.map(({ date, amount }) => [date, amount]),
    [
      ['2024-04-01', '-100.00000000000'],
      ['2024-04-02', '1000.00000000000'],
      ['2024-04-03', '-700.00000000000'],
    ]
  );
  t.equal(parsed.openingBalance, '1100.00000000000');
  t.equal(parsed.closingBalance, '1300.00000000000');
  t.deepEqual(parsed.warnings, []);
  t.end();
});

test('broken running balances and unreadable rows are reported, not guessed', (t) => {
  const parsed = parseStatement([
    ['Date', 'Particulars', 'Debit', 'Credit', 'Balance'],
    ['01/04/2024', 'A', '', '100.00', '100.00'],
    ['02/04/2024', 'B', '50.00', '', '60.00'],
    ['03/04/2024', 'C', '10.00', '10.00', '60.00'],
    ['04/04/2024', 'D', '', '', '60.00'],
    ['Total', '', '60.00', '110.00', ''],
  ]);
  t.equal(parsed.lines.length, 2);
  t.deepEqual(parsed.warnings, [
    'Row 4: skipped, has both a withdrawal and a deposit',
    'Row 5: skipped, no amount',
    'Row 6: skipped, "Total" is not a date',
    'Row 3: the printed balance does not follow from the previous transaction',
  ]);
  t.end();
});

test('a statement without a header row is rejected', (t) => {
  t.throws(
    () =>
      parseStatement([
        ['a', 'b'],
        ['1', '2'],
      ]),
    /header row/
  );
  t.end();
});

const entry = (
  referenceName: string,
  date: string,
  amount: string,
  extra: Partial<BookEntry> = {}
): BookEntry => ({
  referenceType: 'Payment',
  referenceName,
  date,
  amount: d(amount),
  ...extra,
});

const line = (
  row: number,
  date: string,
  amount: string,
  description = '',
  reference = ''
) => ({
  row,
  date,
  amount: d(amount),
  description,
  reference,
});

test('references are compared on their letters and digits', (t) => {
  t.equal(normalizeReference('000123'), '123');
  t.equal(normalizeReference('Chq 123'), 'CHQ123');
  t.equal(normalizeReference('12'), '');
  t.equal(normalizeReference(undefined), '');
  t.end();
});

test('matching needs an equal amount and close dates, and prefers references', (t) => {
  const lines = [
    line(1, '2024-04-05', '-2500.50', 'CHQ PAID SHARMA', '000123'),
    line(2, '2024-04-05', '-2500.50', 'CHQ PAID VERMA', '000124'),
    line(3, '2024-04-06', '10000', 'NEFT CR N0912400999 ACME TRADERS'),
    line(4, '2024-04-30', '-0.10', 'BANK CHARGES'),
    line(5, '2024-06-01', '500', 'LATE DEPOSIT'),
  ];
  const entries = [
    entry('PAY-1', '2024-04-01', '-2500.50', {
      reference: '124',
      party: 'Verma',
    }),
    entry('PAY-2', '2024-04-02', '-2500.50', {
      reference: '123',
      party: 'Sharma',
    }),
    entry('PAY-3', '2024-04-06', '10000', { reference: 'N0912400999' }),
    entry('PAY-4', '2024-04-06', '-10000'),
    entry('PAY-5', '2024-04-01', '500'),
  ];
  t.deepEqual(
    matchStatement(lines, entries).map(({ line, referenceName, reason }) => [
      line,
      referenceName,
      reason,
    ]),
    [
      [0, 'PAY-2', 'reference'],
      [1, 'PAY-1', 'reference'],
      [2, 'PAY-3', 'reference'],
    ],
    'cheques pair by number even when dates favour the other; the sign, the paisa and the date window must agree'
  );
  t.end();
});

test('without references, the closest date wins and nothing is used twice', (t) => {
  const lines = [
    line(1, '2024-04-10', '1000', 'CASH DEP'),
    line(2, '2024-04-03', '1000', 'CASH DEP'),
  ];
  const entries = [
    entry('JV-1', '2024-04-02', '1000', { referenceType: 'JournalEntry' }),
    entry('JV-2', '2024-04-09', '1000', { referenceType: 'JournalEntry' }),
    entry('JV-3', '2024-04-03', '1000', { referenceType: 'JournalEntry' }),
  ];
  t.deepEqual(
    matchStatement(lines, entries).map(({ line, referenceName }) => [
      line,
      referenceName,
    ]),
    [
      [0, 'JV-2'],
      [1, 'JV-3'],
    ]
  );
  t.end();
});
