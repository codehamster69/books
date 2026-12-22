/**
 * Gathers a quarter's Form 138 statement from the books: one challan per
 * salary TDS payment, and under it the employees whose tax of that month it
 * paid, in pay run order.
 */
import { Fyo, t } from 'fyo';
import {
  getMonthLabel,
  getPostedPay,
  getPostedRuns,
  getRows,
  toDay,
  toNumber,
} from 'models/regionalModels/in/payroll/data';
import { ModelNameEnum } from 'models/types';
import type { Form140Challan, Form140Problem } from '../tds-rules/form140';
import { getQuarterDates } from '../tds-rules/form140';
import { getDeductor } from '../tds-rules/form140Data';
import type { Form138Statement } from './form138';
import format from './form138Format.json';
import { localDay } from 'utils/localDay';

const text = (value: unknown) =>
  String((value as string | number | null | undefined) ?? '').trim();
const paise = (value: unknown) => Math.round(toNumber(value) * 100);

export async function loadForm138(
  fyo: Fyo,
  options: {
    taxYear: number;
    quarter: 1 | 2 | 3 | 4;
    previousToken?: string;
    /** `YYYY-MM-DD`, defaults to today */
    created?: string;
  }
): Promise<{ statement: Form138Statement; problems: Form140Problem[] }> {
  const statement: Form138Statement = {
    taxYear: options.taxYear,
    quarter: options.quarter,
    created: options.created ?? localDay(new Date()),
    previousToken: text(options.previousToken),
    deductor: await getDeductor(fyo),
    challans: [],
  };
  if (options.quarter === 4) {
    const message = t`The government has not published the file layout for January to March yet (it carries the yearly salary details), so this file cannot be made.`;
    return { statement, problems: [{ message }] };
  }

  const problems: Form140Problem[] = [];
  const { from, to } = getQuarterDates(options.taxYear, options.quarter);
  const [fromMonth, toMonth] = [from.slice(0, 7), to.slice(0, 7)];
  const runs = await getPostedRuns(fyo, fromMonth, toMonth);
  const pays = (await getPostedPay(fyo, runs)).filter((pay) => pay.tds > 0);
  const payments = await getRows(
    fyo,
    ModelNameEnum.PayrollDues,
    ['name', 'month', 'date', 'amount', 'interest', 'bsrCode', 'challanNumber'],
    { kind: 'TDS', submitted: true, cancelled: false }
  );
  const employees = new Map(
    (
      await getRows(fyo, ModelNameEnum.Employee, [
        'name',
        'officialName',
        'pan',
      ])
    ).map((row) => [text(row.name), row])
  );

  const months = [...new Set(pays.map((pay) => pay.month))];
  for (const month of months) {
    const challans = payments
      .filter((row) => row.month === month)
      .map((row) => ({
        challan: {
          name: text(row.name),
          date: toDay(row.date),
          bsrCode: text(row.bsrCode),
          challanNumber: text(row.challanNumber),
          tax: toNumber(row.amount),
          interest: toNumber(row.interest),
          fee: 0,
          deductees: [] as Form140Challan['deductees'],
        },
        left: paise(row.amount),
      }))
      .sort(
        (a, b) =>
          a.challan.date.localeCompare(b.challan.date) ||
          Number(a.challan.name) - Number(b.challan.name)
      );

    let next = 0;
    let unpaid = 0;
    for (const pay of pays.filter((p) => p.month === month)) {
      const employee = employees.get(pay.employee);
      let tax = paise(pay.tds);
      let amount = paise(pay.taxable);
      while (tax > 0 && next < challans.length) {
        const current = challans[next];
        const part = Math.min(tax, current.left);
        // Pay is split as the tax is; the last part takes what remains.
        const paid = part === tax ? amount : Math.floor((amount * part) / tax);
        if (part > 0) {
          current.challan.deductees.push({
            bill: pay.employee,
            pan: text(employee?.pan).toUpperCase(),
            name: text(employee?.officialName) || pay.employee,
            sectionCode: format.sectionCode,
            date: pay.date,
            amountPaid: paid / 100,
            tax: part / 100,
            rate: 0,
          });
        }
        tax -= part;
        amount -= paid;
        current.left -= part;
        if (!current.left) {
          next += 1;
        }
      }
      unpaid += tax;
    }
    if (unpaid > 0) {
      const due = fyo.format(fyo.pesa(unpaid / 100), 'Currency');
      problems.push({
        message: t`Tax of ${getMonthLabel(
          month
        )} is not paid yet: ${due} is still due. Record the TDS payment first.`,
      });
    }
    statement.challans.push(
      ...challans.map((c) => c.challan).filter((c) => c.deductees.length)
    );
  }
  return { statement, problems };
}
