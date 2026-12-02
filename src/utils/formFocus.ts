type Position = { row: number; field: number };
type Direction = 1 | -1;

export function getFormFocusTarget(
  rows: readonly (readonly boolean[])[],
  current: Position,
  direction: Direction,
  canAddRow = false
): Position | 'add-row' | null {
  if (!rows[current.row]?.[current.field]) {
    return null;
  }

  let field = current.field + direction;
  for (let row = current.row; row >= 0 && row < rows.length; row += direction) {
    const fields = rows[row];
    for (; field >= 0 && field < fields.length; field += direction) {
      if (fields[field]) {
        return { row, field };
      }
    }
    field = direction === 1 ? 0 : (rows[row - 1]?.length ?? 0) - 1;
  }

  return direction === 1 && canAddRow ? 'add-row' : null;
}
