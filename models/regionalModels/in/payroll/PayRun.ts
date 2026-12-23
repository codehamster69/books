import { Fyo, t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import {
  Action,
  ChangeArg,
  FiltersMap,
  HiddenMap,
  ListsMap,
  ListViewSettings,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { getDocStatusListColumn, getLedgerLinkAction } from 'models/helpers';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { Transactional } from 'models/Transactional/Transactional';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import type { Router } from 'vue-router';
import {
  getEmployedDays,
  getLwfRule,
  getMonthDates,
} from 'regional/in/payroll-rules';
import {
  calculatePay,
  EmployeeInfo,
  getMonthsWithoutPay,
  PayInput,
  PayLine,
} from './calculate';
import {
  checkMonth,
  getAdvances,
  getComponents,
  getDeclarations,
  getEmployees,
  getLwfChargesDue,
  getMonthLabel,
  getMonthOptions,
  getPastPay,
  getPaySettings,
  getPayrollAccount,
  getPfChargesDue,
  getPostedPay,
  getPostedRuns,
  getRows,
  makePayrollAccounts,
  PayrollAccount,
  toNumber,
} from './data';
import { getBonusDues, getFinalDues } from './finalDues';

/** Fields of a row the calculation fills in; the rest are typed in. */
const resultFields = [
  'paidDays',
  'gross',
  'deductions',
  'net',
  'pf',
  'esi',
  'professionalTax',
  'lwf',
  'tds',
  'advance',
  'otherDeductions',
  'pfEmployer',
  'pfPension',
  'esiEmployer',
  'lwfEmployer',
  'fullWages',
  'wages',
  'epfWages',
  'epsWages',
  'edliWages',
  'esiWages',
  'taxable',
] as const;

export async function makeSalaryPayment(payRun: Doc, router: Router) {
  const payment = payRun.fyo.doc.getNewDoc(ModelNameEnum.SalaryPayment);
  await payment.set('payRun', payRun.name!);
  await router.push(`/edit/${payment.schemaName}/${payment.name!}`);
}

/** The salaries of a month: worked out here, booked when submitted. */
export class PayRun extends Transactional {
  month?: string;
  employees?: Doc[];
  adjustments?: Doc[];
  lines?: Doc[];
  gross?: Money;
  deductions?: Money;
  net?: Money;
  employerCost?: Money;
  pfCharges?: Money;
  lwfCharges?: Money;
  /** What to check before submitting, not saved */
  notes: string[] = [];

  #sum(field: string): number {
    return (this.employees ?? []).reduce(
      (total, row) => total + toNumber((row[field] as Money | null)?.float),
      0
    );
  }

  async #getEmployeesOfMonth(): Promise<EmployeeInfo[]> {
    const month = this.month!;
    const runs = await getPostedRuns(this.fyo, month, month, String(this.name));
    const paid = new Set(
      (await getPostedPay(this.fyo, runs)).map((pay) => pay.employee)
    );
    return (await getEmployees(this.fyo)).filter(
      (employee) =>
        !paid.has(employee.name) &&
        employee.salary.length &&
        getEmployedDays(month, employee.dateOfJoining, employee.dateOfLeaving)
    );
  }

  /** Works out every row again from what is typed in. */
  async calculate(): Promise<void> {
    if (this.submitted || this.cancelled || !this.month) {
      return;
    }
    const { fyo } = this;
    const month = checkMonth(this.month);
    const except = String(this.name);
    const [employees, components, past, advances, declarations] =
      await Promise.all([
        getEmployees(fyo),
        getComponents(fyo),
        getPastPay(fyo, except),
        getAdvances(fyo, month, except),
        getDeclarations(fyo, getMonthDates(month).taxYear),
      ]);
    const settings = getPaySettings(fyo);
    const byName = new Map(employees.map((info) => [info.name, info]));

    this.lines = [];
    const withoutDays: string[] = [];
    const taxTooLow: string[] = [];
    for (const row of this.employees ?? []) {
      const employee = byName.get(String(row.employee));
      if (!employee) {
        continue;
      }
      const input: PayInput = {
        month,
        employee,
        settings,
        components,
        absentDays: toNumber(row.absentDays),
        daysWorked: toNumber(row.daysWorked),
        paidLeave: toNumber(row.paidLeave),
        overtimeHours: toNumber(row.overtimeHours),
        adjustments: (this.adjustments ?? [])
          .filter((extra) => extra.employee === employee.name)
          .map((extra) => ({
            component: String(extra.component),
            amount: toNumber((extra.amount as Money | null)?.float),
          })),
        past: past.get(employee.name) ?? [],
        advances: advances.get(employee.name) ?? [],
        declaration: declarations.get(employee.name),
      };
      const result = calculatePay(input);
      if (employee.isDaily && !input.daysWorked && !input.paidLeave) {
        withoutDays.push(employee.name);
      }
      if (getMonthsWithoutPay(input, result.tds).length) {
        taxTooLow.push(employee.name);
      }
      for (const field of resultFields) {
        row[field] =
          field === 'paidDays' ? result.paidDays : fyo.pesa(result[field]);
      }
      this.#addLines(employee.name, result.lines);
    }

    this.notes = [
      ...withoutDays.map(
        (name) => t`${name} is paid by the day. Enter the days worked.`
      ),
      ...taxTooLow.map(
        (name) =>
          t`Ledra does not have all the salary ${name} got since April, so the income tax is too low. Add it in Income Tax Details.`
      ),
      ...this.#getLwfNotes(employees),
    ];
    this.gross = fyo.pesa(this.#sum('gross'));
    this.deductions = fyo.pesa(this.#sum('deductions'));
    this.net = fyo.pesa(this.#sum('net'));
    const pfCharges = await getPfChargesDue(
      fyo,
      month,
      (this.employees ?? []).map((row) => ({
        epfWages: toNumber((row.epfWages as Money | null)?.float),
        edliWages: toNumber((row.edliWages as Money | null)?.float),
      })),
      except
    );
    this.pfCharges = fyo.pesa(pfCharges);
    const lwfCharges = await getLwfChargesDue(
      fyo,
      month,
      (this.employees ?? []).map((row) => ({
        employee: String(row.employee),
        lwfEmployer: toNumber((row.lwfEmployer as Money | null)?.float),
      })),
      new Map(employees.map(({ name, state }) => [name, state])),
      except
    );
    this.lwfCharges = fyo.pesa(lwfCharges);
    this.employerCost = fyo.pesa(
      this.#sum('pfEmployer') +
        this.#sum('pfPension') +
        this.#sum('esiEmployer') +
        this.#sum('lwfEmployer') +
        lwfCharges
    );
  }

  /** States whose fund starts at more workers than the business has there. */
  #getLwfNotes(employees: EmployeeInfo[]): string[] {
    const month = this.month!;
    const states = new Map(employees.map(({ name, state }) => [name, state]));
    const charged = (this.employees ?? [])
      .filter((row) => toNumber((row.lwfEmployer as Money | null)?.float))
      .map((row) => states.get(String(row.employee))!);
    return [...new Set(charged)].flatMap((state) => {
      const least = getLwfRule(month, state)?.minEmployees ?? 0;
      const count = employees.filter(
        (employee) =>
          employee.state === state &&
          getEmployedDays(month, employee.dateOfJoining, employee.dateOfLeaving)
      ).length;
      return count < least
        ? [
            t`The labour welfare fund of ${state} starts at ${least} workers, except for factories. If it does not apply to you, turn it off in Payroll settings.`,
          ]
        : [];
    });
  }

  #addLines(employee: string, lines: PayLine[]) {
    for (const line of lines) {
      this.push('lines', {
        employee,
        component: line.component,
        type: line.type,
        wageKind: line.wageKind,
        taxTreatment: line.taxTreatment,
        amount: this.fyo.pesa(line.amount),
      });
    }
  }

  async load() {
    await super.load();
    // Brings back the notes, and the amounts if an employee has changed
    await this.calculate();
  }

  async change({ changed }: ChangeArg) {
    if (this.submitted || this.cancelled) {
      return;
    }
    if (changed === 'month' && this.month) {
      const { end } = getMonthDates(checkMonth(this.month));
      this.date = DateTime.fromISO(end).toJSDate();
      const employees = await this.#getEmployeesOfMonth();
      this.employees = [];
      this.adjustments = [];
      for (const { name } of employees) {
        this.push('employees', { employee: name });
      }
    }
    if (['month', 'employees', 'adjustments'].includes(changed)) {
      await this.calculate();
    }
  }

  async beforeSync() {
    await super.beforeSync();
    await this.calculate();
  }

  async beforeSubmit() {
    await super.beforeSubmit();
    await this.calculate();
    await makePayrollAccounts(this.fyo, this.#getAccountsUsed());
  }

  async beforeCancel() {
    await super.beforeCancel();
    const payments = await getRows(
      this.fyo,
      ModelNameEnum.SalaryPayment,
      ['name'],
      { payRun: this.name!, submitted: true, cancelled: false }
    );
    if (payments.length) {
      throw new ValidationError(
        t`Salaries from this pay run are paid. Cancel the salary payment first.`
      );
    }
    // A later run of the month carries only its part of the PF charges.
    const month = this.month!;
    const later = (await getPostedRuns(this.fyo, month, month)).find(
      (run) => Number(run.name) > Number(this.name)
    );
    if (later) {
      throw new ValidationError(
        t`Cancel pay run ${later.name} of the same month first.`
      );
    }
  }

  async validate() {
    const month = checkMonth(this.month);
    if (!this.cancelled) {
      await this.#validateRows(month);
    }
    await super.validate();
  }

  async #validateRows(month: string) {
    if (!this.employees?.length) {
      throw new ValidationError(
        t`Nobody is left to be paid for ${getMonthLabel(month)}.`
      );
    }
    const runs = await getPostedRuns(this.fyo, month, month, String(this.name));
    const paid = new Map(
      (await getPostedPay(this.fyo, runs)).map((pay) => [
        pay.employee,
        pay.payRun,
      ])
    );
    const names = new Set<string>();
    for (const row of this.employees) {
      const employee = String(row.employee);
      if (names.has(employee)) {
        throw new ValidationError(t`${employee} is listed twice.`);
      }
      names.add(employee);
      const other = paid.get(employee);
      if (other) {
        throw new ValidationError(
          t`${employee} is already paid for this month in pay run ${other}.`
        );
      }
      const typed = [
        row.absentDays,
        row.daysWorked,
        row.paidLeave,
        row.overtimeHours,
      ].map(toNumber);
      const { days } = getMonthDates(month);
      if (
        typed.some((value) => value < 0) ||
        typed[0] > days ||
        typed[1] + typed[2] > days
      ) {
        throw new ValidationError(t`Check the days of ${employee}.`);
      }
      if ((row.net as Money).isNegative()) {
        throw new ValidationError(
          t`More is taken from ${employee} than they earn this month.`
        );
      }
    }
    for (const extra of this.adjustments ?? []) {
      const employee = String(extra.employee);
      if (!names.has(employee)) {
        throw new ValidationError(
          t`${employee} has extra pay but is not in this pay run.`
        );
      }
      if (!(extra.amount as Money).isPositive()) {
        throw new ValidationError(t`Enter an amount for ${employee}.`);
      }
    }
  }

  #getAccountsUsed(): PayrollAccount[] {
    const accounts: PayrollAccount[] = ['salaryAccount', 'payableAccount'];
    const add = (fields: string[], ...keys: PayrollAccount[]) => {
      if (fields.some((field) => this.#sum(field) > 0)) {
        accounts.push(...keys);
      }
    };
    add(['pf', 'pfEmployer', 'pfPension'], 'pfAccount', 'employerPfAccount');
    add(['esi', 'esiEmployer'], 'esiAccount', 'employerEsiAccount');
    add(['professionalTax'], 'ptAccount');
    add(['lwf', 'lwfEmployer'], 'lwfAccount', 'employerLwfAccount');
    add(['tds'], 'tdsAccount');
    add(['advance'], 'advanceAccount');
    return accounts;
  }

  async getPosting() {
    const { fyo } = this;
    if (!this.submitted) {
      // The accounts may still have to be made, on submit.
      return null;
    }
    const posting = new LedgerPosting(this, fyo);
    const account = (key: PayrollAccount) => getPayrollAccount(fyo, key);
    const centers = new Map(
      (await getRows(fyo, ModelNameEnum.Employee, ['name', 'costCenter'])).map(
        (row) => [String(row.name), (row.costCenter as string) || '']
      )
    );
    const own = new Map(
      (
        await getRows(fyo, ModelNameEnum.SalaryComponent, ['name', 'account'])
      ).map((row) => [String(row.name), (row.account as string) || ''])
    );

    for (const line of this.lines ?? []) {
      const amount = line.amount as Money;
      const chosen = own.get(String(line.component));
      if (line.type === 'Deduction') {
        await posting.credit(chosen!, amount);
      } else {
        await posting.debit(
          chosen || account('salaryAccount'),
          amount,
          centers.get(String(line.employee))
        );
      }
    }

    const debit = async (
      key: PayrollAccount,
      fields: string[],
      extra?: Money
    ) => {
      for (const row of this.employees ?? []) {
        const amount = fields.reduce(
          (total, field) => total.add((row[field] as Money | null) ?? 0),
          fyo.pesa(0)
        );
        if (!amount.isZero()) {
          await posting.debit(
            account(key),
            amount,
            centers.get(String(row.employee))
          );
        }
      }
      if (extra && !extra.isZero()) {
        await posting.debit(account(key), extra);
      }
    };
    await debit(
      'employerPfAccount',
      ['pfEmployer', 'pfPension'],
      this.pfCharges ?? undefined
    );
    await debit('employerEsiAccount', ['esiEmployer']);
    await debit(
      'employerLwfAccount',
      ['lwfEmployer'],
      this.lwfCharges ?? undefined
    );

    const credit = async (
      key: PayrollAccount,
      fields: string[],
      extra?: Money
    ) => {
      const amount = fields
        .reduce((total, field) => total.add(this.#sum(field)), fyo.pesa(0))
        .add(extra ?? 0);
      if (!amount.isZero()) {
        await posting.credit(account(key), amount);
      }
    };
    await credit(
      'pfAccount',
      ['pf', 'pfEmployer', 'pfPension'],
      this.pfCharges ?? undefined
    );
    await credit('esiAccount', ['esi', 'esiEmployer']);
    await credit('ptAccount', ['professionalTax']);
    await credit(
      'lwfAccount',
      ['lwf', 'lwfEmployer'],
      this.lwfCharges ?? undefined
    );
    await credit('tdsAccount', ['tds']);
    await credit('advanceAccount', ['advance']);
    await credit('payableAccount', ['net']);
    return posting;
  }

  /** Adds extra pay, leaving out what is already on the pay run. */
  async addExtras(
    extras: { employee: string; component: string; amount: number }[]
  ): Promise<number> {
    const listed = new Set((this.employees ?? []).map((row) => row.employee));
    let added = 0;
    for (const { employee, component, amount } of extras) {
      const exists = (this.adjustments ?? []).some(
        (row) => row.employee === employee && row.component === component
      );
      if (!exists && amount > 0 && listed.has(employee)) {
        this.push('adjustments', {
          employee,
          component,
          amount: this.fyo.pesa(amount),
        });
        added += 1;
      }
    }
    if (added) {
      this._setDirty(true);
      await this.calculate();
    }
    return added;
  }

  hidden: HiddenMap = { lwfCharges: () => !this.lwfCharges?.float };

  static lists: ListsMap = { month: () => getMonthOptions() };

  static filters: FiltersMap = {};

  static getActions(fyo: Fyo): Action[] {
    const isDraft = (doc: Doc) => !doc.submitted && !!doc.month;
    const report = async (added: number) => {
      const { showToast } = await import('src/utils/interactive');
      showToast({
        type: added ? 'success' : 'info',
        message: added
          ? t`Added to the changes of this month. Check the amounts.`
          : t`There is nothing to add.`,
      });
    };
    return [
      {
        label: t`Pay salaries`,
        type: 'primary',
        condition: (doc) => doc.isSubmitted,
        action: makeSalaryPayment,
      },
      {
        label: t`Payslips`,
        group: t`View`,
        condition: (doc) => doc.isSubmitted,
        action: async (doc, router) => {
          await router.push({
            path: '/payslips',
            query: { payRun: String(doc.name) },
          });
        },
      },
      {
        label: t`Yearly bonus`,
        group: t`Add`,
        condition: isDraft,
        action: async (doc) => {
          const payRun = doc as PayRun;
          await report(await payRun.addExtras(await getBonusDues(payRun)));
        },
      },
      {
        label: t`Gratuity and leave of those leaving`,
        group: t`Add`,
        condition: isDraft,
        action: async (doc) => {
          const payRun = doc as PayRun;
          await report(await payRun.addExtras(await getFinalDues(payRun)));
        },
      },
      getLedgerLinkAction(fyo),
    ];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        {
          label: t`Month`,
          fieldname: 'month',
          fieldtype: 'Data',
          display: (value) => getMonthLabel(String(value)),
        },
        getDocStatusListColumn(),
        'date',
        'gross',
        'net',
      ],
    };
  }
}
