import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { getPayslipHtml, getPayslipsHtml, Payslip } from 'utils/payslip';
import { generateXLS } from 'utils/xls';
import {
  buildEcr,
  esiHeader,
  getBankProblems,
  getBankRows,
  getEcrProblems,
  getEsiProblems,
  getEsiRows,
  PayrollFileRow,
} from '../files';
import { getDues, loadMonthFiles } from '../load';
import { loadPayslips } from '../payslips';

const base: PayrollFileRow = {
  employee: 'Asha',
  officialName: '',
  uan: '100200300400',
  pfMember: 'Automatic',
  esiNumber: '1234567890',
  esiMember: 'Automatic',
  bankAccountNumber: '00112233445566',
  ifsc: 'SBIN0001234',
  dateOfLeaving: '',
  leavingReason: '',
  gross: 20000,
  unpaid: 18087,
  paidDays: 31,
  absentDays: 0,
  pf: 1800,
  pfEmployer: 550,
  pfPension: 1250,
  epfWages: 15000,
  epsWages: 15000,
  edliWages: 15000,
  esiWages: 20000,
};

const rows: PayrollFileRow[] = [
  base,
  {
    ...base,
    employee: 'Ravi K.',
    officialName: 'Ravi Kumar-2',
    uan: '',
    esiNumber: '',
    ifsc: '',
    paidDays: 12.5,
    absentDays: 3,
    dateOfLeaving: '2026-12-15',
    leavingReason: 'Retrenched',
  },
  {
    ...base,
    employee: 'Idle',
    paidDays: 0,
    absentDays: 31,
    gross: 0,
    unpaid: 0,
    pf: 0,
    pfEmployer: 0,
    pfPension: 0,
    epfWages: 0,
    epsWages: 0,
    edliWages: 0,
    esiWages: 0,
  },
  { ...base, employee: 'Boss', esiNumber: '', esiWages: 0, epfWages: 0 },
];

test('ECR lines', (t) => {
  t.equal(
    buildEcr(rows),
    '100200300400#~#ASHA#~#20000#~#15000#~#15000#~#15000#~#1800#~#1250#~#550#~#0#~#0\r\n' +
      '#~#RAVI KUMAR-2#~#20000#~#15000#~#15000#~#15000#~#1800#~#1250#~#550#~#3#~#0\r\n' +
      '100200300400#~#IDLE#~#0#~#0#~#0#~#0#~#0#~#0#~#0#~#31#~#0\r\n'
  );
  t.equal(buildEcr([]), '');
  t.deepEqual(
    getEcrProblems(rows).map((p) => p.employee),
    ['Ravi K.']
  );
  t.end();
});

test('ESI rows', (t) => {
  t.deepEqual(getEsiRows(rows, '2026-12'), [
    esiHeader,
    ['1234567890', 'Asha', '31', '20000', '0', ''],
    ['', 'Ravi Kumar', '13', '20000', '10', '15/12/2026'],
    ['1234567890', 'Idle', '0', '0', '1', ''],
  ]);
  const died = { ...base, dateOfLeaving: '2026-12-01', leavingReason: 'Died' };
  t.equal(getEsiRows([died], '2026-12')[1][4], '5');
  t.equal(getEsiRows([died], '2027-01')[1][4], '0');
  t.deepEqual(
    getEsiProblems(rows).map((p) => p.employee),
    ['Ravi K.']
  );
  t.end();
});

test('bank rows leave out those without bank details', (t) => {
  t.deepEqual(getBankRows(rows, '2026-12').slice(0, 2), [
    ['Name', 'Account Number', 'IFSC', 'Amount', 'Remark'],
    [
      'Asha',
      '00112233445566',
      'SBIN0001234',
      '18087.00',
      'Salary December 2026',
    ],
  ]);
  t.equal(getBankRows(rows, '2026-12').length, 3);
  t.deepEqual(
    getBankProblems(rows).map((p) => p.employee),
    ['Ravi K.']
  );
  t.end();
});

test('xls structure', (t) => {
  const file = generateXLS('Sheet1', getEsiRows(rows, '2026-12'));
  t.deepEqual(
    Array.from(file.slice(0, 8)),
    [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
  );
  t.equal(file.length, 512 * 11, 'header, 4096 byte stream, directory, FAT');
  const text = Buffer.from(file).toString('latin1');
  const wide = (s: string) => Buffer.from(s, 'utf16le').toString('latin1');
  for (const value of ['1234567890', 'Ravi Kumar', 'Last Working Day']) {
    t.ok(text.includes(wide(value)), value);
  }

  // Long tables continue in records no longer than 8224 bytes.
  const long = generateXLS(
    'Long',
    Array.from({ length: 2000 }, (_, i) => [`Employee ${i}`, 'x'.repeat(30)])
  );
  const view = new DataView(long.buffer);
  const ids: number[] = [];
  let longest = 0;
  for (let at = 512, ends = 0; ends < 2; ) {
    const id = view.getUint16(at, true);
    const size = view.getUint16(at + 2, true);
    ids.push(id);
    longest = Math.max(longest, size);
    ends += id === 0x000a ? 1 : 0;
    at += 4 + size;
  }
  t.ok(longest <= 8224);
  t.ok(ids.includes(0x003c), 'has CONTINUE');
  t.equal(ids.filter((id) => id === 0x00fd).length, 4000);
  t.end();
});

const slip: Payslip = {
  company: 'A & B <Traders>',
  address: '"Main" Road',
  monthLabel: 'December 2026',
  name: '<script>alert(1)</script>',
  code: '',
  designation: '',
  department: '',
  joiningDate: '01/04/2020',
  pan: '',
  uan: '',
  esiNumber: '',
  bankAccountNumber: '00112233445566',
  paidDays: 31,
  unpaidDays: 0,
  earnings: [{ label: 'Basic <b>', amount: 120000 }],
  otherDeductions: [{ label: 'Canteen', amount: 500 }],
  pf: 1800,
  esi: 0,
  professionalTax: 200,
  lwf: 0,
  tds: 0,
  advance: 0,
  gross: 120000,
  deductions: 2500,
  net: 117500,
  pfEmployer: 1800,
  esiEmployer: 0,
  yearGross: 240000,
  yearTds: 0,
  leaveBalance: 1,
};

test('payslip HTML is escaped and totalled', (t) => {
  const html = getPayslipHtml(slip);
  t.notOk(html.includes('<script>'));
  t.ok(html.includes('A &amp; B &lt;Traders&gt;'));
  t.ok(html.includes('Basic &lt;b&gt;'));
  t.ok(html.includes('&quot;Main&quot; Road'));
  t.ok(html.includes('XXXX5566'));
  t.notOk(html.includes('00112233445566'));
  for (const value of ['1,20,000.00', '2,500.00', '1,17,500.00', 'Canteen']) {
    t.ok(html.includes(value), value);
  }
  t.ok(html.includes('Rupees One Lakh Seventeen Thousand Five Hundred Only'));
  t.notOk(html.includes('Labour Welfare Fund'), 'zeros are left out');
  t.equal(
    getPayslipsHtml([slip, slip]).split('break-before:page').length,
    2,
    'one page break between two slips'
  );
  t.end();
});

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

test('the loaders read posted pay', async (t) => {
  const settings = fyo.singles.PayrollSettings!;
  await settings.setMultiple({ hasPf: true, hasEsi: true });
  await settings.sync();
  const employee = fyo.doc.getNewDoc(ModelNameEnum.Employee, {
    name: 'Asha',
    dateOfJoining: '2020-04-01',
    uan: '100200300400',
  } as never);
  await employee.append('salary', {
    component: 'Basic Salary',
    amount: fyo.pesa(15000),
  });
  await employee.sync();

  const names: string[] = [];
  for (const month of ['2026-10', '2026-11']) {
    const run = fyo.doc.getNewDoc(ModelNameEnum.PayRun);
    await run.set('month', month);
    await run.sync();
    await run.submit();
    names.push(String(run.name));
  }

  const [row] = await loadMonthFiles(fyo, '2026-11');
  t.equal(row.epfWages, 15000);
  t.equal(row.uan, '100200300400');
  const dues = await getDues(fyo, '2026-11');
  t.ok(dues.find((due) => due.kind === 'PF')!.amount > 0);
  t.deepEqual(await loadMonthFiles(fyo, '2026-12'), []);

  const [first] = await loadPayslips(fyo, names[0]);
  const [second] = await loadPayslips(fyo, names[1]);
  t.equal(first.yearGross, 15000);
  t.equal(second.yearGross, 30000);
  t.equal(second.monthLabel, 'November 2026');
  t.deepEqual(second.earnings, [{ label: 'Basic Salary', amount: 15000 }]);
});

closeTestFyo(fyo, __filename);
