/**
 * Up/Down row movement for keyboard use of lists and reports, Tally style:
 * the highlight skips rows the user cannot act on (folded or blank rows) and
 * stops at the first and last row instead of wrapping.
 */
export interface NavigableRow {
  folded?: boolean;
  isEmpty?: boolean;
}

export function isNavigableRow(row: NavigableRow | undefined): boolean {
  return !!row && !row.folded && !row.isEmpty;
}

/**
 * Index of the row the highlight moves to, or the current index when there is
 * nowhere to go. A current index of -1 (nothing highlighted yet) starts from
 * the first row going down, or the last row going up.
 */
export function getNextRowIndex(
  rows: NavigableRow[],
  current: number,
  direction: 1 | -1
): number {
  let index = current;
  if (current < 0 || current >= rows.length) {
    index = direction === 1 ? -1 : rows.length;
  }

  for (let i = index + direction; i >= 0 && i < rows.length; i += direction) {
    if (isNavigableRow(rows[i])) {
      return i;
    }
  }

  return isNavigableRow(rows[current]) ? current : -1;
}

/** The highlighted row gets a thin border in the text colour, no fill. */
export const selectedRowStyle = {
  outline: '1px solid currentColor',
  outlineOffset: '-1px',
};
