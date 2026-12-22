import { PayRun } from 'models/regionalModels/in/payroll/PayRun';
import { PayrollDues } from 'models/regionalModels/in/payroll/PayrollDues';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import formatData from '../../tds-rules/form140Format.json';
import {
  buildForm138,
  Form138Statement,
  getForm138FileName,
  getForm138Problems,
} from '../form138';
import { loadForm138 } from '../form138Data';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const address = {
  lines: ['12 MG Road'],
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
};
const company = {
  name: 'Scriptia Private Limited',
  pan: 'AABCS1234D',
  address,
  email: 'accounts@example.com',
  phone: '9876543210',
};

function sampleStatement(): Form138Statement {
  return {
    taxYear: 2026,
    quarter: 2,
    created: '2026-10-20',
    previousToken: '',
    deductor: {
      ...company,
      tan: 'BLRS12345E',
      gstin: '',
      deductorType: 'K',
      responsible: {
        ...company,
        name: 'Ravi Kumar',
        pan: 'ABCPK1234F',
        designation: 'Director',
      },
    },
    challans: [
      {
        name: '1',
        date: '2026-08-07',
        bsrCode: '0510001',
        challanNumber: '00042',
        tax: 5000,
        interest: 0,
        fee: 0,
        deductees: [
          {
            bill: 'Asha',
            pan: 'ABCPA1234F',
            name: 'Asha Rao',
            sectionCode: '1002',
            date: '2026-07-31',
            amountPaid: 150000,
            tax: 5000,
            rate: 0,
          },
        ],
      },
    ],
  };
}

const rows = (file: string) =>
  file
    .trimEnd()
    .split('\r\n')
    .map((line) => line.split('^'));
const messages = (statement: Form138Statement) =>
  getForm138Problems(statement).map((p) => p.message);

test('Form 138 records follow the official layout', (t) => {
  const statement = sampleStatement();
  t.deepEqual(messages(statement), []);
  const [fh, bh, cd, dd] = rows(buildForm138(statement));
  // field counts in Protean's Form 138 Q1 to Q3 file format
  t.deepEqual(
    [fh.length, bh.length, cd.length, dd.length],
    [18, 72, 30, 45],
    'field counts'
  );
  t.equal(formatData.fieldCounts.DD, 45);
  // as in Protean's sample file: the same places of CD and DD are filled
  const filled = (row: string[]) => row.flatMap((v, i) => (v ? [i + 1] : []));
  t.deepEqual(
    filled(cd),
    [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 15, 17, 19, 21, 22, 23, 24, 25]
  );
  // the sample leaves 18 (deposited) empty; the format makes it mandatory
  t.deepEqual(
    filled(dd),
    [1, 2, 3, 4, 5, 6, 8, 9, 15, 18, 19, 20, 24, 25, 27, 29]
  );
  t.equal(bh[48], '0', 'salary detail count, as in the sample');
  t.deepEqual([fh[2], fh[3], bh[4], bh[17]], ['SL1', 'R', '138', 'Q2']);
  t.equal(bh[46], '5000.00', 'batch total');
  t.equal(cd[20], '5000.00', 'tax of the employee records');
  // PAN, name, section, deposited, paid on, amount, tax, deducted, deposited
  t.deepEqual(
    [8, 9, 15, 18, 19, 20, 24, 25, 27, 28, 29, 32].map((i) => dd[i - 1]),
    [
      'ABCPA1234F',
      'Asha Rao',
      '1002',
      'Y',
      '31072026',
      '150000.00',
      '5000.00',
      '5000.00',
      '31072026',
      '',
      '07082026',
      '',
    ]
  );
  t.equal(getForm138FileName(statement), 'BLRS12345E_138_Q2_2026-27.txt');
  t.end();
});

test('an employee without a PAN', (t) => {
  const statement = sampleStatement();
  const deductee = statement.challans[0].deductees[0];
  deductee.pan = '';
  t.ok(messages(statement)[0].includes('PAN is missing'), 'under 20%');
  deductee.tax = 30000;
  t.deepEqual(messages(statement), []);
  const dd = rows(buildForm138(statement))[3];
  t.deepEqual([dd[7], dd[31]], ['PANNOTAVBL', 'C']);
  t.end();
});

test('no file for January to March', (t) => {
  const statement = { ...sampleStatement(), quarter: 4 as const };
  t.throws(() => buildForm138(statement), /no published layout/);
  t.end();
});

async function newRun(month: string) {
  const run = fyo.doc.getNewDoc(ModelNameEnum.PayRun) as PayRun;
  await run.set('month', month);
  await run.sync();
  await run.submit();
  return run;
}

async function pay(date: string, amount: number, challanNumber: string) {
  const due = fyo.doc.getNewDoc(ModelNameEnum.PayrollDues, {
    account: 'Cash',
    bsrCode: '0510001',
    challanNumber,
  }) as PayrollDues;
  await due.setMultiple({ kind: 'TDS', month: '2026-10' });
  await due.setMultiple({ date: new Date(date), amount: fyo.pesa(amount) });
  await due.sync();
  await due.submit();
}

test('Form 138 from a pay run and its TDS payments', async (t) => {
  for (const [name, salary] of [
    ['Meera', 300000],
    ['Ravi', 250000],
  ] as const) {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.Employee, {
      name,
      dateOfJoining: '2020-04-01',
      pan: name === 'Meera' ? 'ABCPM1234F' : 'ABCPK1234F',
      gender: 'Female',
    });
    await doc.append('salary', {
      component: 'Basic Salary',
      amount: fyo.pesa(salary),
    });
    await doc.sync();
  }
  const run = await newRun('2026-10');
  const [meera, ravi] = run.employees!.map(
    (row) => (row.tds as { float: number }).float
  );
  t.ok(meera > 0 && ravi > 0, 'tax is deducted');

  const options = {
    taxYear: 2026,
    quarter: 3 as const,
    created: '2026-12-22',
  };
  let loaded = await loadForm138(fyo, options);
  t.ok(
    loaded.problems[0].message.startsWith(
      'Tax of October 2026 is not paid yet'
    ),
    'unpaid month'
  );

  // the first payment falls short of Meera's tax, so her record is split
  await pay('2026-11-05', meera - 1000, '00001');
  await pay('2026-11-07', ravi + 1000, '00002');
  loaded = await loadForm138(fyo, options);
  t.deepEqual(loaded.problems, []);
  const { challans } = loaded.statement;
  t.deepEqual(
    challans.map((c) => c.deductees.map((d) => [d.bill, d.tax])),
    [
      [['Meera', meera - 1000]],
      [
        ['Meera', 1000],
        ['Ravi', ravi],
      ],
    ]
  );
  t.equal(
    challans[0].deductees[0].amountPaid + challans[1].deductees[0].amountPaid,
    300000,
    'pay is split, not repeated'
  );
  const found = messages(loaded.statement);
  t.ok(
    found.some((m) => m.startsWith('TAN')),
    'company TAN is asked for'
  );
  t.ok(
    found.some((m) => m.startsWith('Person responsible')),
    'person responsible is asked for'
  );

  const fourth = await loadForm138(fyo, { ...options, quarter: 4 });
  t.equal(fourth.problems.length, 1);
  t.ok(fourth.problems[0].message.includes('January to March'));
  t.deepEqual(getForm138Problems(fourth.statement), []);
});

closeTestFyo(fyo, __filename);
