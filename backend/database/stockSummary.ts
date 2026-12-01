import type { Database } from 'better-sqlite3';
import type {
  StockSummaryOptions,
  StockSummaryRow,
} from 'reports/inventory/stockSummaryTypes';
import {
  DEFAULT_MONEY_SCALE,
  sqlExactSum,
  unitsFromDecimal,
  unitsFromParts,
  unitsToDecimal,
  unitsToNumber,
} from 'utils/exactMoney';
import type DatabaseCore from './core';

const quantityScale = 11;
const movementBuckets = ['opening', 'inward', 'outward'] as const;
const buckets = [...movementBuckets, 'closing'] as const;

type StockLot = { quantity: bigint; rate: bigint; next?: StockLot };
type FifoTotals = {
  first?: StockLot;
  last?: StockLot;
  onHand: bigint;
  totals: Record<
    typeof movementBuckets[number],
    { quantity: bigint; value: bigint }
  >;
};

type SqlRow = Pick<StockSummaryRow, 'item' | 'location'> &
  Record<
    `${typeof buckets[number]}${'Quantity' | 'Value'}${'Whole' | 'Frac'}`,
    bigint
  >;

function recordMovement(
  state: FifoTotals,
  quantity: bigint,
  rate: bigint,
  opening: boolean
) {
  let value = 0n;
  if (quantity > 0n) {
    if (rate < 0n) {
      return;
    }

    const lot = { quantity, rate };
    if (state.last) {
      state.last.next = lot;
    } else {
      state.first = lot;
    }
    state.last = lot;
    value = quantity * rate;
  } else {
    let remaining = -quantity;
    // Stock Ledger skips issues with insufficient stock in their FIFO queue.
    if (remaining > state.onHand) {
      return;
    }

    while (remaining > 0n && state.first) {
      const lot = state.first;
      const used = remaining < lot.quantity ? remaining : lot.quantity;
      value -= used * lot.rate;
      remaining -= used;
      lot.quantity -= used;
      if (lot.quantity === 0n) {
        state.first = lot.next;
      }
    }
    if (!state.first) {
      state.last = undefined;
    }
  }

  state.onHand += quantity;
  const bucket = opening ? 'opening' : quantity > 0n ? 'inward' : 'outward';
  const sign = bucket === 'outward' ? -1n : 1n;
  state.totals[bucket].quantity += sign * quantity;
  state.totals[bucket].value += sign * value;
}

/** Keep FIFO replay inside SQLite, with one ordered queue per item/location/batch. */
function registerFifo(
  connection: Database,
  moneyScale: number,
  valueScale: number
) {
  const valueDivisor = 10n ** BigInt(moneyScale + quantityScale - valueScale);
  connection.aggregate<FifoTotals>('stock_summary_fifo', {
    start: () => ({
      onHand: 0n,
      totals: {
        opening: { quantity: 0n, value: 0n },
        inward: { quantity: 0n, value: 0n },
        outward: { quantity: 0n, value: 0n },
      },
    }),
    step: (
      state,
      quantity: unknown,
      rate?: string | null,
      opening?: number
    ) => {
      // SQLite supplies the remaining arguments even though the typings describe one input.
      const quantityUnits = unitsFromDecimal(quantity as number, quantityScale);
      const rateUnits =
        quantityUnits > 0n ? unitsFromDecimal(rate, moneyScale) : 0n;
      recordMovement(state, quantityUnits, rateUnits, Boolean(opening));
    },
    result: ({ onHand, totals }) => {
      const { opening, inward, outward } = totals;
      const amounts = {
        ...totals,
        closing: {
          quantity: onHand,
          value: opening.value + inward.value - outward.value,
        },
      };
      return JSON.stringify(
        Object.fromEntries(
          buckets.flatMap((bucket) => {
            const { quantity, value } = amounts[bucket];
            return [
              [`${bucket}Quantity`, unitsToDecimal(quantity, quantityScale)],
              [
                `${bucket}Value`,
                unitsToDecimal(value / valueDivisor, valueScale),
              ],
            ];
          })
        )
      );
    },
  });
}

export async function getStockSummary(
  db: DatabaseCore,
  options: StockSummaryOptions
): Promise<StockSummaryRow[]> {
  const {
    item,
    location,
    fromDate,
    toDateExclusive,
    groupByLocation,
    moneyScale = DEFAULT_MONEY_SCALE,
  } = options;
  if (
    !db.schemaMap.StockLedgerEntry ||
    (fromDate && toDateExclusive && fromDate >= toDateExclusive)
  ) {
    return [];
  }

  // Keep two extra fraction digits for summing products across batches and locations.
  const valueScale = Math.min(moneyScale + 2, 15);
  const fields = buckets.flatMap((bucket) => [
    { name: `${bucket}Quantity`, scale: quantityScale },
    { name: `${bucket}Value`, scale: valueScale },
  ]);
  const values = fields.map(
    ({ name }) => `json_extract(totals, '$.${name}') as ${name}`
  );
  const sums = fields.map(({ name, scale }) =>
    sqlExactSum([{ column: name, sign: 1 }], name, scale)
  );
  const where = ['quantity <> 0'];
  const bindings: (string | null)[] = [fromDate ?? null];
  if (toDateExclusive) {
    where.push('date < ?');
    bindings.push(toDateExclusive);
  }
  if (item) {
    where.push('item = ?');
    bindings.push(item);
  }
  if (location) {
    where.push('location = ?');
    bindings.push(location);
  }

  const client = db.knex!.client as {
    acquireConnection(): Promise<Database>;
    releaseConnection(connection: Database): Promise<void>;
  };
  const connection = await client.acquireConnection();
  let rows: SqlRow[];
  try {
    registerFifo(connection, moneyScale, valueScale);
    // Stock movements remove their ledger rows on cancellation.
    rows = connection
      .prepare(
        `
      with fifo as (
        select item, location, stock_summary_fifo(
          quantity, rate, date < ? order by date, created, name
        ) as totals
        from StockLedgerEntry
        where ${where.join(' and ')}
        group by item, location, coalesce(batch, '')
      ), amounts as (select item, location, ${values.join(', ')} from fifo)
      select item, ${
        groupByLocation ? 'location' : 'null as location'
      }, ${sums.join(', ')}
      from amounts
      group by item${groupByLocation ? ', location' : ''}
      order by item${groupByLocation ? ', location' : ''}
    `
      )
      .safeIntegers()
      .all(...bindings) as SqlRow[];
  } finally {
    await client.releaseConnection(connection);
  }

  return rows.map((row) => {
    const amounts = (bucket: typeof buckets[number]) => ({
      quantity: unitsToNumber(
        unitsFromParts(
          row[`${bucket}QuantityWhole`],
          row[`${bucket}QuantityFrac`],
          quantityScale
        ),
        quantityScale
      ),
      value: unitsToDecimal(
        unitsFromParts(
          row[`${bucket}ValueWhole`],
          row[`${bucket}ValueFrac`],
          valueScale
        ),
        valueScale
      ),
    });
    const opening = amounts('opening');
    const inward = amounts('inward');
    const outward = amounts('outward');
    const closing = amounts('closing');
    return {
      item: row.item,
      location: row.location,
      openingQuantity: opening.quantity,
      openingValue: opening.value,
      inwardQuantity: inward.quantity,
      inwardValue: inward.value,
      outwardQuantity: outward.quantity,
      outwardValue: outward.value,
      closingQuantity: closing.quantity,
      closingValue: closing.value,
    };
  });
}
