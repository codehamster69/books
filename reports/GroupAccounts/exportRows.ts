/** The statement on screen as a sheet, for Excel and CSV. */
import { t } from 'fyo';
import { Consolidation, formatAmount, StatementRow } from './consolidate';

/** Printed on the page and on every sheet, so that no one takes it for more */
export const getOwnUseNote = () =>
  t`For the owner's own use only. These are not consolidated financial statements: part ownership and goodwill are not worked out.`;

export function getHeader(companies: string[]): string[] {
  return [t`Account`, ...companies, t`Inter-company`, t`Total`];
}

/** `asNumbers` gives Excel cells it can add up; CSV keeps exact text. */
export function getStatementMatrix(
  companies: string[],
  rows: StatementRow[],
  asNumbers = false
): (string | number)[][] {
  return [
    [getOwnUseNote()],
    getHeader(companies),
    ...rows.map((row) => [
      '  '.repeat(row.depth) + row.label,
      ...row.values.map((v) =>
        asNumbers ? Number(formatAmount(v)) : formatAmount(v)
      ),
    ]),
  ];
}

export function describeSuggestion(
  s: Consolidation['suggestions'][number],
  companies: string[],
  money: (units: bigint) => string
): { title: string; detail: string } {
  const seller = companies[s.seller];
  const buyer = companies[s.buyer];
  if (s.kind === 'balance') {
    return {
      title: t`${buyer} owes ${seller}`,
      detail: t`${seller}'s books say ${money(
        s.sellerAmount
      )}; ${buyer}'s books show ${money(s.buyerAmount)}.`,
    };
  }

  return {
    title: t`${seller} sold to ${buyer}`,
    detail: t`${seller}'s books show sales of ${money(
      s.sellerAmount
    )}; ${buyer}'s books show expenses of ${money(s.buyerAmount)}.`,
  };
}
