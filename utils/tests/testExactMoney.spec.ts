import Database from 'better-sqlite3';
import test from 'tape';
import {
  sqlExactSum,
  sqlMoneyParts,
  unitsFromDecimal,
  unitsFromParts,
  unitsToDecimal,
  unitsToNumber,
} from '../exactMoney';

test('unitsFromDecimal parses exact units at scale 11', (t) => {
  const cases: [string | number | null, bigint][] = [
    ['4062.50000000000', 406250000000000n],
    ['-12.345', -1234500000000n],
    ['0', 0n],
    ['', 0n],
    [null, 0n],
    ['+5', 500000000000n],
    ['100', 10000000000000n],
    ['0.123456789012345', 12345678901n],
    [0.1, 10000000000n],
    [0.3, 30000000000n],
    [1e-7, 10000n],
  ];
  for (const [input, expected] of cases) {
    t.equal(unitsFromDecimal(input), expected, JSON.stringify(input));
  }
  for (const input of ['abc', '1e5']) {
    t.throws(() => unitsFromDecimal(input), /not a decimal number/, input);
  }
  t.end();
});

test('unitsToDecimal round trips with fixed precision', (t) => {
  const cases: [string, number][] = [
    ['4062.50000000000', 11],
    ['-12.34500000000', 11],
    ['0.00000000000', 11],
    ['-0.50000000000', 11],
    ['7.05', 2],
    ['42', 0],
  ];
  for (const [decimal, scale] of cases) {
    t.equal(unitsToDecimal(unitsFromDecimal(decimal, scale), scale), decimal);
  }
  t.end();
});

test('unitsFromParts combines signed integer parts', (t) => {
  t.equal(unitsFromParts(5, -25, 2), 475n);
  t.equal(unitsFromParts(5n, 25n, 2), 525n);
  t.equal(unitsFromParts('5', '25', 2), 525n);
  t.equal(unitsFromParts(null, 25, 2), 25n);
  t.equal(unitsFromParts(5, null, 2), 500n);
  t.throws(() => unitsFromParts(2 ** 53, 0), /unsafe integer/);
  t.throws(() => unitsFromParts(0, 2 ** 53), /unsafe integer/);
  t.end();
});

test('unitsToNumber converts exact units for display', (t) => {
  t.equal(unitsToNumber(406250000000000n), 4062.5);
  t.end();
});

test('SQL money helpers reject invalid identifiers', (t) => {
  const invalid = 'debit; drop table t';
  t.throws(() => sqlMoneyParts(invalid), /invalid column name/);
  t.throws(
    () => sqlExactSum([{ column: invalid, sign: 1 }], 'net'),
    /invalid column name/
  );
  t.throws(
    () => sqlExactSum([{ column: 'debit', sign: 1 }], invalid),
    /invalid column name/
  );
  t.end();
});

test('SQLite sums decimal text exactly across rows and accounts', (t) => {
  const db = new Database(':memory:');
  try {
    db.exec('create table t(account text, debit text, credit text)');
    const insert = db.prepare('insert into t values (?, ?, ?)');
    const expected = new Map<string, bigint>();
    let total = 0n;
    function add(account: string, debit: string | null, credit: string | null) {
      insert.run(account, debit, credit);
      const net = unitsFromDecimal(debit) - unitsFromDecimal(credit);
      expected.set(account, (expected.get(account) ?? 0n) + net);
      total += net;
    }

    for (let i = 0; i < 1000; i++) {
      add('repeated', '0.10000000000', '0.20000000000');
    }
    add('adjustments', '-12.34500000000', null);
    add('adjustments', null, '7');
    add('large', '123456789.12300000000', null);

    const net = sqlExactSum(
      [
        { column: 'debit', sign: 1 },
        { column: 'credit', sign: -1 },
      ],
      'net'
    );
    type NetRow = { netWhole: number; netFrac: number };
    const row = db.prepare(`select ${net} from t`).get() as NetRow;
    t.equal(
      unitsFromParts(row.netWhole, row.netFrac),
      total,
      'net across accounts'
    );

    const groups = db
      .prepare(`select account, ${net} from t group by account`)
      .all() as (NetRow & { account: string })[];
    t.equal(groups.length, expected.size, 'one result per account');
    for (const group of groups) {
      t.equal(
        unitsFromParts(group.netWhole, group.netFrac),
        expected.get(group.account),
        group.account
      );
    }

    const debit = sqlExactSum([{ column: 'debit', sign: 1 }], 'debit');
    const repeated = db
      .prepare(`select ${debit} from t where account = ?`)
      .get('repeated') as {
      debitWhole: number;
      debitFrac: number;
    };
    t.equal(
      unitsFromParts(repeated.debitWhole, repeated.debitFrac),
      10000000000000n,
      'exact debit sum is 100'
    );
    // SQLite >= 3.43 compensates float sums, but the old reports summed
    // in JavaScript, which drifts
    const jsFloatSum = Array.from({ length: 1000 }, () => 0.1).reduce(
      (a, b) => a + b,
      0
    );
    t.notEqual(jsFloatSum, 100, 'JavaScript float sum drifts from 100');
  } finally {
    db.close();
  }
  t.end();
});
