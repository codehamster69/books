import { DateTime } from 'luxon';
import { getItem, getStockMovement } from 'models/inventory/tests/helpers';
import { MovementTypeEnum } from 'models/inventory/types';
import { ModelNameEnum } from 'models/types';
import { ValuationMethod } from 'models/inventory/types';
import {
  getRawStockLedgerEntries,
  getStockBalanceEntries,
  getStockLedgerEntries,
} from 'reports/inventory/helpers';
import { StockSummary } from 'reports/inventory/StockSummary';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Summary Item';
const openingOnlyItem = 'Opening Only';
const location = 'Second Store';

async function move(
  date: string,
  type: MovementTypeEnum,
  stockItem: string,
  quantity: number,
  rate: number,
  from?: string,
  to?: string
) {
  const movement = await getStockMovement(
    type,
    DateTime.fromISO(date).toJSDate(),
    [{ item: stockItem, quantity, rate, from, to }],
    fyo
  );
  await movement.sync();
  await movement.submit();
  return movement;
}

function rawRows(report: StockSummary) {
  return report.reportData.map((row) => row.cells.map((cell) => cell.rawValue));
}

test('Stock Summary reconciles FIFO values by item and location', async (t) => {
  await fyo.doc.getNewDoc(ModelNameEnum.Item, getItem(item, 1.25)).sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, getItem(openingOnlyItem, 0.45))
    .sync();
  await fyo.doc.getNewDoc(ModelNameEnum.Location, { name: location }).sync();

  const { MaterialReceipt, MaterialTransfer, MaterialIssue } = MovementTypeEnum;
  await move(
    '2024-05-31',
    MaterialReceipt,
    item,
    3.25,
    1.25,
    undefined,
    'Stores'
  );
  await move(
    '2024-05-31',
    MaterialReceipt,
    openingOnlyItem,
    2,
    0.45,
    undefined,
    'Stores'
  );
  await move(
    '2024-06-01',
    MaterialReceipt,
    item,
    1.2,
    2.35,
    undefined,
    'Stores'
  );
  await move(
    '2024-06-20',
    MaterialTransfer,
    item,
    0.75,
    1.25,
    'Stores',
    location
  );
  await move('2024-06-30T23:30:00', MaterialIssue, item, 2.75, 8.99, 'Stores');
  await move('2024-07-01', MaterialReceipt, item, 4, 9, undefined, 'Stores');
  const cancelled = await move(
    '2024-06-02',
    MaterialReceipt,
    item,
    4,
    9,
    undefined,
    'Stores'
  );

  const report = new StockSummary(fyo);
  await report.initialize();
  await report.set('fromDate', '2024-06-01', false);
  await report.set('toDate', '2024-06-30');
  t.equal(
    rawRows(report)[1]?.at(-2),
    5.7,
    'posted receipt contributes to closing quantity'
  );
  await cancelled.cancel();
  t.ok(report.shouldRefresh, 'cancelled ledger entries invalidate the report');
  await report.updateData(undefined, true);
  t.deepEqual(
    rawRows(report),
    [
      [
        openingOnlyItem,
        2,
        '0.9000000000000',
        0,
        '0.0000000000000',
        0,
        '0.0000000000000',
        2,
        '0.9000000000000',
      ],
      [
        item,
        3.25,
        '4.0625000000000',
        1.95,
        '3.7575000000000',
        3.5,
        '4.6500000000000',
        1.7,
        '3.1700000000000',
      ],
    ],
    'item totals include opening-only stock, the entire closing day, and FIFO cost across lots'
  );

  await report.set('item', item, false);
  await report.set('groupByLocation', true);
  t.deepEqual(
    rawRows(report),
    [
      [
        item,
        location,
        0,
        '0.0000000000000',
        0.75,
        '0.9375000000000',
        0,
        '0.0000000000000',
        0.75,
        '0.9375000000000',
      ],
      [
        item,
        'Stores',
        3.25,
        '4.0625000000000',
        1.2,
        '2.8200000000000',
        3.5,
        '4.6500000000000',
        0.95,
        '2.2325000000000',
      ],
    ],
    'FIFO valuation is independent for each location'
  );

  t.equal(
    report.reportData[0].cells.at(-1)?.value,
    fyo.format(fyo.pesa('0.94'), 'Currency'),
    'closing value is displayed to the nearest paisa'
  );

  await report.set('location', location);
  t.deepEqual(
    rawRows(report),
    [
      [
        item,
        location,
        0,
        '0.0000000000000',
        0.75,
        '0.9375000000000',
        0,
        '0.0000000000000',
        0.75,
        '0.9375000000000',
      ],
    ],
    'location filter limits stock movements and balances'
  );
});

test('Stock Summary closing matches the existing Stock Balance report', async (t) => {
  const summary = new StockSummary(fyo);
  await summary.initialize();
  await summary.set('fromDate', '2024-06-01', false);
  await summary.set('item', item, false);
  await summary.set('groupByLocation', true, false);
  await summary.set('toDate', '2024-06-30');

  // Same valuation the existing Stock Balance report uses.
  const computed = getStockLedgerEntries(
    await getRawStockLedgerEntries(fyo),
    ValuationMethod.FIFO
  );
  const balances = getStockBalanceEntries(computed, {
    item,
    fromDate: '2024-06-01',
    // Stock Balance treats toDate as midnight (an upstream bug that drops
    // later entries on the last day), so pass the end of the day explicitly.
    toDate: '2024-06-30T23:59:59.999',
  });

  for (const row of rawRows(summary)) {
    const loc = row[1];
    const expected = balances.filter((b) => b.location === loc);
    const qty = expected.reduce((sum, b) => sum + b.balanceQuantity, 0);
    const value = expected.reduce((sum, b) => sum + b.balanceValue, 0);
    // Stock Balance sums in floating point, so compare at display precision.
    t.equal(
      Number(row.at(-2)).toFixed(4),
      qty.toFixed(4),
      `${String(loc)} closing quantity`
    );
    t.equal(
      Number(row.at(-1)).toFixed(2),
      value.toFixed(2),
      `${String(loc)} closing value`
    );
  }
});

closeTestFyo(fyo, __filename);
