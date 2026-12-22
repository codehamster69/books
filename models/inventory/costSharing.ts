import { StockQueue } from './stockQueue';

/** Extra cost per unit for each row, in proportion to value or quantity. */
export function shareCost(
  rows: { rate: number; quantity: number }[],
  total: number,
  by: 'Value' | 'Quantity'
): number[] {
  const value = rows.reduce((sum, row) => sum + row.rate * row.quantity, 0);
  const quantity = rows.reduce((sum, row) => sum + row.quantity, 0);
  // Goods received free have no value to go by.
  if (by === 'Quantity' || !value) {
    return rows.map(() => (quantity ? total / quantity : 0));
  }
  return rows.map(({ rate }) => (total * rate) / value);
}

export interface CostedEntry {
  name: string;
  /** Item, location and batch: each is a queue of its own */
  key: string;
  rate: number;
  quantity: number;
}

/**
 * How much more the goods that left stock would have cost, first in first
 * out, had the entries in `added` come in at that much more per unit.
 */
export function getOutwardChange(
  entries: CostedEntry[],
  added: Map<string, number>
): number {
  const before = new Map<string, StockQueue>();
  const after = new Map<string, StockQueue>();
  const queue = (queues: Map<string, StockQueue>, key: string) => {
    const found = queues.get(key) ?? new StockQueue();
    queues.set(key, found);
    return found;
  };
  let change = 0;
  for (const { name, key, rate, quantity } of entries) {
    if (quantity > 0) {
      queue(before, key).inward(rate, quantity);
      queue(after, key).inward(rate + (added.get(name) ?? 0), quantity);
      continue;
    }
    const oldCost = queue(before, key).outward(-quantity) ?? 0;
    const newCost = queue(after, key).outward(-quantity) ?? 0;
    change += (newCost - oldCost) * -quantity;
  }
  return change;
}
