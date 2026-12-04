import { getSavePath } from 'src/utils/ui';
import type { reconcileTally } from '../../importers/tally/reconcileTally';

export type TallyReconciliationResult = Awaited<
  ReturnType<typeof reconcileTally>
>;

function safeText(value: string): string {
  // Spreadsheet applications may evaluate text beginning with a formula marker.
  return /^[\s\u0000-\u001f]*[=+\-@]/.test(value) ? `'${value}` : value;
}

export function tallyReconciliationToCSV(
  result: TallyReconciliationResult,
  source = 'Tally'
): string {
  const hasClosing = result.rows.some(
    (row) => row.closingBalance !== undefined
  );
  const headers = ['Ledger', source, 'Ledra', 'Difference', 'OK'];
  if (hasClosing) headers.push(`${source} Closing`, 'Closing Difference');

  const rows = [headers];
  for (const row of result.rows) {
    const values = [
      safeText(row.tallyName),
      row.tally,
      row.ledra,
      row.difference,
      row.ok ? 'Yes' : 'No',
    ];
    if (hasClosing) {
      values.push(row.closingBalance ?? '', row.closingDifference ?? '');
    }
    rows.push(values);
  }

  rows.push([
    'TOTAL',
    result.totals.tally,
    result.totals.ledra,
    result.totals.difference,
    result.ok ? 'Yes' : 'No',
    ...(hasClosing ? ['', ''] : []),
  ]);
  return rows
    .map((row) =>
      row
        .map((cell) =>
          /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell
        )
        .join(',')
    )
    .join('\r\n');
}

export async function saveTallyReconciliationCSV(
  result: TallyReconciliationResult,
  filename = 'Tally Reconciliation',
  source = 'Tally'
): Promise<void> {
  const { canceled, filePath } = await getSavePath(filename, 'csv');
  if (canceled || !filePath) return;
  await ipc.saveData(tallyReconciliationToCSV(result, source), filePath);
}
