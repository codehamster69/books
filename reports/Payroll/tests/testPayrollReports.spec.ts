import { ModelNameEnum } from 'models/types';
import { PayRun } from 'models/regionalModels/in/payroll/PayRun';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { EmployerCost } from '../EmployerCost';
import { GratuityLiability } from '../GratuityLiability';
import { LeaveBalance } from '../LeaveBalance';
import { PayrollReport } from '../PayrollReport';
import { SalaryRegister } from '../SalaryRegister';
import { SalaryTaxStatement } from '../SalaryTaxStatement';
import { StatutoryBonus } from '../StatutoryBonus';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

async function addEmployee(
  name: string,
  salary: Record<string, number>,
  values: Record<string, unknown> = {}
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.Employee, {
    name,
    dateOfJoining: '2020-04-01',
    pan: 'ABCPK1234F',
    gender: 'Male',
    ...values,
  } as never);
  for (const [component, amount] of Object.entries(salary)) {
    await doc.append('salary', { component, amount: fyo.pesa(amount) });
  }
  await doc.sync();
}

async function newRun(month: string) {
  const run = fyo.doc.getNewDoc(ModelNameEnum.PayRun) as PayRun;
  await run.set('month', month);
  return run;
}

const row = (run: PayRun, name: string) =>
  run.employees!.find((r) => r.employee === name)!;

/** Raw values of each line, by column. */
async function read(report: PayrollReport) {
  await report.initialize();
  return report.reportData.map((line) =>
    Object.fromEntries(
      line.cells.map((cell, i) => [report.columns[i].fieldname, cell.rawValue])
    )
  );
}

const names = (report: PayrollReport) => report.columns.map((c) => c.fieldname);

test('setup: two months of salaries', async (t) => {
  const settings = fyo.singles.PayrollSettings!;
  await settings.setMultiple({
    hasPf: true,
    hasEsi: true,
    state: 'Maharashtra',
  });
  await settings.sync();

  t.deepEqual(await read(new SalaryRegister(fyo)), [], 'nothing posted yet');

  await addEmployee(
    'Asha',
    { 'Basic Salary': 15000, 'House Rent Allowance': 5000 },
    { gender: 'Female', leavePerYear: 12, leaveOpening: 3 }
  );
  await addEmployee('Ravi', {
    'Basic Salary': 60000,
    'House Rent Allowance': 30000,
    'Special Allowance': 60000,
  });
  await addEmployee('Mohan', { 'Basic Salary': 600 }, { salaryType: 'Daily' });
  await fyo.doc
    .getNewDoc(ModelNameEnum.TaxDeclaration, {
      employee: 'Ravi',
      taxYear: '2026-27',
      earlierSalary: fyo.pesa(900000),
      earlierTax: fyo.pesa(60000),
    } as never)
    .sync();

  const october = await newRun('2026-10');
  await row(october, 'Mohan').set('daysWorked', 26);
  await row(october, 'Asha').set('paidLeave', 2);
  await october.sync();
  await october.submit();

  const advance = fyo.doc.getNewDoc(ModelNameEnum.EmployeeAdvance, {
    employee: 'Asha',
    date: new Date('2026-11-05T00:00:00'),
    amount: fyo.pesa(5000),
    monthlyRecovery: fyo.pesa(3000),
    account: 'Test Bank of Scriptia',
  } as never);
  await advance.sync();
  await advance.submit();

  const november = await newRun('2026-11');
  await row(november, 'Mohan').set('daysWorked', 20);
  await november.append('adjustments', {
    employee: 'Asha',
    component: 'Bonus',
    amount: fyo.pesa(1000),
  });
  await november.sync();
  await november.submit();

  await addEmployee(
    'Neha',
    { 'Basic Salary': 26000 },
    { dateOfJoining: '2025-01-01' }
  );
});

test('salary register', async (t) => {
  const report = new SalaryRegister(fyo);
  const latest = await read(report);
  t.equal(report.fromMonth, '2026-11');
  t.equal(report.toMonth, '2026-11');
  t.equal(latest.length, 4);
  // 21,000 - 1,800 PF - 113 ESI - 3,000 advance
  t.equal(latest[0].net, 16087);
  t.equal(latest[0]['earning-Bonus'], 1000);

  report.fromMonth = '2026-10';
  const lines = await read(report);
  t.deepEqual(
    lines.map((l) => [l.month, l.employee]),
    [
      ['October 2026', 'Asha'],
      ['October 2026', 'Mohan'],
      ['October 2026', 'Ravi'],
      ['November 2026', 'Asha'],
      ['November 2026', 'Mohan'],
      ['November 2026', 'Ravi'],
      ['Total', ''],
    ]
  );
  t.notOk(names(report).includes('lwf'));
  t.notOk(names(report).includes('otherDeductions'));
  const total = lines[6];
  const expected = {
    paidDays: 168,
    'earning-Basic Salary': 177600,
    'earning-House Rent Allowance': 70000,
    'earning-Special Allowance': 120000,
    'earning-Bonus': 1000,
    gross: 368600,
    pf: 6912,
    esi: 433,
    professionalTax: 800,
    // (1,50,800 - 60,000) / 6, rounded up to 15,134 in both months
    tds: 30268,
    advance: 3000,
    net: 327187,
  };
  for (const [key, value] of Object.entries(expected)) {
    t.equal(total[key], value, key);
  }
  t.ok(report.reportData[6].cells.every((c) => c.bold));

  report.toMonth = '2026-10';
  report.employee = 'Mohan';
  const [mohan] = await read(report);
  t.deepEqual(names(report), [
    'month',
    'employee',
    'paidDays',
    'earning-Basic Salary',
    'gross',
    'pf',
    'esi',
    'professionalTax',
    'net',
  ]);
  t.equal(mohan.net, 13411);
});

test('employer cost', async (t) => {
  const report = new EmployerCost(fyo);
  report.fromMonth = '2026-10';
  report.toMonth = '2026-11';
  const lines = await read(report);
  t.deepEqual(
    lines.map((l) => [l.employee, l.gross, l.pf, l.esi, l.cost]),
    [
      ['Asha', 41000, 3600, 976, 45576],
      ['Mohan', 27600, 3312, 897, 31809],
      ['Ravi', 300000, 0, 0, 300000],
      // 653 in October and 635 in November
      ['PF insurance and admin charges', '', '', '', 1288],
      ['Total', 368600, 6912, 1873, 378673],
    ]
  );
});

test('salary tax statement', async (t) => {
  const report = new SalaryTaxStatement(fyo);
  report.taxYear = '2026-27';
  const lines = await read(report);
  t.deepEqual(
    lines.map((l) => [
      l.employee,
      l.taxable,
      l.tds,
      l.earlierSalary,
      l.earlierTax,
    ]),
    [
      ['Asha', 41000, 0, 0, 0],
      ['Mohan', 27600, 0, 0, 0],
      ['Ravi', 300000, 30268, 900000, 60000],
      ['Total', 368600, 30268, 900000, 60000],
    ]
  );
  t.equal(lines[2].pan, 'ABCPK1234F');
  t.equal(lines[2].regime, 'New');
});

test('gratuity liability', async (t) => {
  const report = new GratuityLiability(fyo);
  report.onDate = '2026-11-30';
  const lines = await read(report);
  t.deepEqual(
    lines.map((l) => [l.employee, l.years, l.wages, l.amount, l.isDue]),
    [
      ['Asha', 7, 15000, 60577, 'Yes'],
      ['Mohan', 7, 15600, 63000, 'Yes'],
      ['Neha', 2, 26000, 30000, 'No'],
      ['Ravi', 7, 120000, 484615, 'Yes'],
      ['Total', '', 176600, 638192, ''],
    ]
  );
});

test('statutory bonus', async (t) => {
  const report = new StatutoryBonus(fyo);
  report.taxYear = '2026-27';
  const lines = await read(report);
  t.deepEqual(
    lines.map((l) => [l.employee, l.paidDays, l.wages, l.bonus]),
    [
      // 8.33% of 7,000 a month
      ['Asha', 61, 30000, 1166],
      ['Mohan', 46, 27600, 1032],
      ['Ravi', 61, 240000, 0],
      ['Total', 168, 297600, 2198],
    ]
  );
});

test('leave balance', async (t) => {
  const lines = await read(new LeaveBalance(fyo));
  t.deepEqual(
    lines.map((l) => [l.employee, l.opening, l.earned, l.taken, l.left]),
    [
      ['Asha', 3, 2, 2, 3],
      ['Mohan', 0, 0, 0, 0],
      ['Neha', 0, 0, 0, 0],
      ['Ravi', 0, 0, 0, 0],
    ]
  );
});

closeTestFyo(fyo, __filename);
