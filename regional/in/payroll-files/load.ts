import { Fyo } from 'fyo';
import {
  getDues,
  getPaySettings,
  getPostedPay,
  getPostedRuns,
  getRows,
  getUnpaidSalaries,
  toDay,
} from 'models/regionalModels/in/payroll/data';
import { ModelNameEnum } from 'models/types';
import type { PayrollFileRow } from './files';

export { getDues };

/** The posted pay of a month, one row for each employee. */
export async function loadMonthFiles(
  fyo: Fyo,
  month: string
): Promise<PayrollFileRow[]> {
  const runs = await getPostedRuns(fyo, month, month);
  const pay = await getPostedPay(fyo, runs);
  const unpaid = new Map(
    await Promise.all(
      runs.map(
        async ({ name }) => [name, await getUnpaidSalaries(fyo, name)] as const
      )
    )
  );
  const employees = new Map(
    (
      await getRows(fyo, ModelNameEnum.Employee, [
        'name',
        'officialName',
        'uan',
        'pfMember',
        'esiNumber',
        'esiMember',
        'bankAccountNumber',
        'ifsc',
        'dateOfLeaving',
        'leavingReason',
      ])
    ).map((row) => [String(row.name), row])
  );
  const { hasEsi, hasPf } = getPaySettings(fyo);

  return pay
    .map((row) => {
      const details = employees.get(row.employee) ?? {};
      const text = (key: string) =>
        ((details[key] as string | null | undefined) ?? '').trim();
      return {
        ...row,
        officialName: text('officialName'),
        uan: text('uan'),
        pfMember: hasPf ? text('pfMember') : 'No',
        unpaid: unpaid.get(row.payRun)?.get(row.employee) ?? 0,
        esiNumber: text('esiNumber'),
        esiMember: hasEsi ? text('esiMember') : 'No',
        bankAccountNumber: text('bankAccountNumber'),
        ifsc: text('ifsc'),
        dateOfLeaving: toDay(details.dateOfLeaving),
        leavingReason: text('leavingReason'),
      };
    })
    .sort((a, b) => a.employee.localeCompare(b.employee));
}
