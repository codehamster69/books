import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  getAdvances,
  getDues,
  getLeaveBalances,
  getUnpaidSalaries,
} from '../payroll/data';
import { getFinalDues, getGratuityDue } from '../payroll/finalDues';
import { PayRun } from '../payroll/PayRun';
import { PayrollDues } from '../payroll/PayrollDues';
import { SalaryPayment } from '../payroll/SalaryPayment';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const BANK = 'Test Bank of Scriptia';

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
  return doc;
}

async function newRun(month: string) {
  const run = fyo.doc.getNewDoc(ModelNameEnum.PayRun) as PayRun;
  await run.set('month', month);
  return run;
}

const row = (run: PayRun, name: string) =>
  run.employees!.find((r) => r.employee === name)!;
const num = (value: unknown) => (value as Money).float;

async function balance(account: string) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['debit', 'credit'],
    filters: { account },
  });
  return rows.reduce((sum, r) => sum + Number(r.debit) - Number(r.credit), 0);
}

async function throws(t: test.Test, call: Promise<unknown>, regex: RegExp) {
  try {
    await call;
    t.fail(`expected ${String(regex)}`);
  } catch (error) {
    t.match((error as Error).message, regex);
  }
}

test('setup: staff', async (t) => {
  const components = await fyo.db.getAllRaw(ModelNameEnum.SalaryComponent);
  t.equal(components.length, 14, 'usual components are there');

  const settings = fyo.singles.PayrollSettings!;
  await settings.setMultiple({
    hasPf: true,
    hasEsi: true,
    state: 'Maharashtra',
  });
  await settings.sync();

  const asha = await addEmployee(
    'Asha',
    { 'Basic Salary': 15000, 'House Rent Allowance': 5000 },
    { gender: 'Female', leavePerYear: 12 }
  );
  t.equal(num(asha.totalSalary), 20000);
  await addEmployee('Ravi', {
    'Basic Salary': 60000,
    'House Rent Allowance': 30000,
    'Special Allowance': 60000,
  });
  await addEmployee('Mohan', { 'Basic Salary': 600 }, { salaryType: 'Daily' });
  await addEmployee(
    'Left',
    { 'Basic Salary': 10000 },
    { dateOfLeaving: '2026-09-30', leavingReason: 'Resigned' }
  );
});

test('arrears of a raise carry PF but no ESI', async (t) => {
  const run = await newRun('2026-10');
  const add = (component: string) =>
    run.append('adjustments', {
      employee: 'Asha',
      component,
      amount: fyo.pesa(1000),
    });
  await add('Arrears of a Raise');
  t.equal(num(row(run, 'Asha').pf), 1920);
  t.equal(num(row(run, 'Asha').esi), 113);
  await add('Arrears');
  t.equal(num(row(run, 'Asha').pf), 2040);
  t.equal(num(row(run, 'Asha').esi), 120);
});

test('bad employee details are refused', async (t) => {
  await throws(t, addEmployee('X', {}, { uan: '123' }), /UAN has 12 digits/);
  await throws(
    t,
    addEmployee(
      'Y',
      {},
      { dateOfLeaving: '2019-01-01', leavingReason: 'Died' }
    ),
    /before the joining/
  );
});

test('a pay run fills in and works out the month', async (t) => {
  const run = await newRun('2026-10');
  t.deepEqual(
    run.employees!.map((r) => r.employee),
    ['Asha', 'Mohan', 'Ravi'],
    'those who left are not listed'
  );

  const asha = row(run, 'Asha');
  t.equal(num(asha.gross), 20000);
  t.equal(num(asha.fullWages), 15000);
  t.equal(num(asha.pf), 1800);
  t.equal(num(asha.pfPension), 1250);
  t.equal(num(asha.esi), 113);
  t.equal(num(asha.esiEmployer), 488);
  t.equal(num(asha.professionalTax), 0, 'women up to 25,000 are exempt');
  t.equal(num(asha.tds), 0);

  const ravi = row(run, 'Ravi');
  // 60,000 basic of 1,50,000: allowances count for the part over half
  t.equal(num(ravi.fullWages), 75000);
  t.equal(num(ravi.pf), 0, 'a new joiner over the ceiling');
  t.equal(num(ravi.professionalTax), 200);
  // 1,50,000 for October to March = 9,00,000, less 75,000: no tax
  t.equal(num(ravi.tds), 0);

  const mohan = row(run, 'Mohan');
  t.equal(num(mohan.gross), 0);
  await mohan.set('daysWorked', 26);
  t.equal(num(mohan.gross), 15600);
  t.equal(num(mohan.pf), 1872);

  await asha.set('absentDays', 3.1);
  t.equal(num(asha.gross), 18000, 'pay is cut for unpaid days');
  await asha.set('absentDays', 0);
  await asha.set('paidLeave', 2);
  await asha.set('overtimeHours', 10);
  // 15,000 / 26 / 8 x 2 x 10
  t.equal(num(asha.gross), 21442);
  await asha.set('overtimeHours', 0);

  await run.sync();
  await run.submit();
  t.ok(run.isSubmitted);

  const total = (fields: string[]) =>
    run.employees!.reduce(
      (sum, r) => sum + fields.reduce((s, f) => s + num(r[f]), 0),
      0
    );
  t.equal(num(run.pfCharges), 653, 'EDLI 153 and admin minimum 500');
  t.equal(
    await balance('PF Payable'),
    -(total(['pf', 'pfEmployer', 'pfPension']) + 653)
  );
  t.equal(await balance('ESI Payable'), -total(['esi', 'esiEmployer']));
  t.equal(await balance('Payroll Payable'), -num(run.net));
  t.equal(await balance('Salary'), num(run.gross));

  const leave = await getLeaveBalances(fyo);
  t.deepEqual(leave.get('Asha'), { opening: 0, earned: 1, taken: 2, left: -1 });
  await throws(t, (await newRun('2026-10')).sync(), /Nobody is left/);
});

test('salaries and dues are paid', async (t) => {
  const [{ name }] = await fyo.db.getAllRaw(ModelNameEnum.PayRun);
  const pay = fyo.doc.getNewDoc(ModelNameEnum.SalaryPayment, {
    account: BANK,
  }) as SalaryPayment;
  await pay.set('payRun', name as string);
  t.equal(pay.employees!.length, 3);
  t.equal(pay.month, 'October 2026');
  await pay.sync();
  await pay.submit();
  t.equal(await balance('Payroll Payable'), 0);
  t.ok(
    [...(await getUnpaidSalaries(fyo, String(name))).values()].every((v) => !v)
  );
  const run = (await fyo.doc.getDoc(
    ModelNameEnum.PayRun,
    name as string
  )) as PayRun;
  await throws(t, run.cancel(), /Cancel the salary payment first/);

  const due = fyo.doc.getNewDoc(ModelNameEnum.PayrollDues, {
    account: BANK,
  }) as PayrollDues;
  await due.setMultiple({ kind: 'PF', month: '2026-10' });
  await due.sync();
  await due.submit();
  t.equal(await balance('PF Payable'), 0);
  const [pf, esi] = await getDues(fyo, '2026-10');
  t.equal(pf.amount, pf.paid);
  t.equal(pf.dueDate, '2026-11-15');
  t.equal(esi.paid, 0);
  const again = fyo.doc.getNewDoc(ModelNameEnum.PayrollDues, {
    account: BANK,
  }) as PayrollDues;
  await again.setMultiple({ kind: 'PF', month: '2026-10' });
  await throws(t, again.sync(), /nothing to pay/);
});

test('advances come back from salary, and TDS spreads over the year', async (t) => {
  const advance = fyo.doc.getNewDoc(ModelNameEnum.EmployeeAdvance, {
    employee: 'Asha',
    date: new Date('2026-11-05T00:00:00'),
    amount: fyo.pesa(5000),
    monthlyRecovery: fyo.pesa(3000),
    account: BANK,
  } as never);
  await advance.sync();
  await advance.submit();
  t.equal(await balance('Employee Advances'), 5000);

  const ravi = await fyo.doc.getDoc(ModelNameEnum.Employee, 'Ravi');
  const joined = ravi.dateOfJoining as Date;
  await ravi.set('dateOfJoining', new Date('2020-01-01T00:00:00'));
  await ravi.sync();
  t.ok(
    (await newRun('2026-11')).notes.some((note) =>
      /all the salary Ravi got since April/.test(note)
    ),
    'April to September are missing'
  );
  await ravi.set('dateOfJoining', joined);
  await ravi.sync();

  const details = fyo.doc.getNewDoc(ModelNameEnum.TaxDeclaration, {
    employee: 'Ravi',
    taxYear: '2026-27',
    earlierSalary: fyo.pesa(900000),
    earlierTax: fyo.pesa(60000),
  } as never);
  await details.sync();

  const run = await newRun('2026-11');
  // 18,00,000 - 75,000 = 17,25,000: 1,20,000 + 25,000 = 1,45,000 and cess
  // = 1,50,800, less 60,000, over the five months from November
  t.equal(num(row(run, 'Ravi').tds), 18160);
  t.ok(run.notes.some((note) => /^Mohan is paid by the day/.test(note)));
  t.notOk(run.notes.some((note) => /^Ledra does not have/.test(note)));
  t.equal(num(row(run, 'Asha').advance), 3000);
  await row(run, 'Mohan').set('daysWorked', 20);
  await run.append('adjustments', {
    employee: 'Asha',
    component: 'Bonus',
    amount: fyo.pesa(1000),
  });
  t.equal(num(row(run, 'Asha').gross), 21000);
  await run.sync();
  await run.submit();
  t.equal(await balance('Employee Advances'), 2000);
  t.equal((await getAdvances(fyo, '2026-12')).get('Asha')![0].balance, 2000);
  await throws(t, advance.cancel(), /already taken back/);

  await run.cancel();
  t.equal(await balance('Employee Advances'), 5000);
  t.equal(await balance('TDS on Salary'), 0);
});

test('someone leaving gets gratuity and is paid to the day', async (t) => {
  const asha = await fyo.doc.getDoc(ModelNameEnum.Employee, 'Asha');
  await asha.setMultiple({
    dateOfLeaving: new Date('2026-11-15T00:00:00'),
    leavingReason: 'Resigned',
    leaveOpening: 11,
  });
  await asha.sync();
  const run = await newRun('2026-11');
  t.equal(num(row(run, 'Asha').gross), 10000);
  // Seven years (six and seven months), 15 days at 15,000 / 26
  t.deepEqual(
    (await getFinalDues(run)).map(({ component, amount }) => [
      component,
      amount,
    ]),
    [
      ['Gratuity', 60577],
      ['Leave Encashment', 5769],
    ]
  );
  await run.addExtras(await getFinalDues(run));
  t.equal(num(row(run, 'Asha').gross), 76346);
  t.equal(num(row(run, 'Asha').advance), 5000, 'the whole advance');
  t.equal(num(row(run, 'Asha').pf), 900, 'no PF on gratuity');
  t.notOk(getGratuityDue(15000, '2022-01-01', '2026-06-30', 'Resigned').isDue);
  t.ok(getGratuityDue(15000, '2025-01-01', '2026-06-30', 'Died').isDue);
});

test('the welfare fund minimum is topped up, booked and owed', async (t) => {
  const settings = fyo.singles.PayrollSettings!;
  await settings.setMultiple({ hasLwf: true, state: 'Madhya Pradesh' });
  await settings.sync();

  const run = await newRun('2026-12');
  await row(run, 'Mohan').set('daysWorked', 26);
  t.deepEqual(
    run.employees!.map((r) => num(r.lwfEmployer)),
    [50, 50]
  );
  t.equal(num(run.lwfCharges), 2400, '2,500 less 50 for each of two');
  t.ok(run.notes.some((note) => /starts at 10 workers/.test(note)));
  await run.sync();
  await run.submit();
  t.equal(await balance('LWF Payable'), -2520, '2,500 and 10 from each');
  t.equal(await balance('Employer LWF'), 2500);
  const lwf = (await getDues(fyo, '2026-12')).find((d) => d.kind === 'LWF')!;
  t.equal(lwf.amount, 2520);
  await run.cancel();
  t.equal(await balance('LWF Payable'), 0);
});

closeTestFyo(fyo, __filename);
