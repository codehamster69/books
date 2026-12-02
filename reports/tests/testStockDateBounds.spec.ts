import { DateTime } from 'luxon';
import { getItem, getStockMovement } from 'models/inventory/tests/helpers';
import { MovementTypeEnum } from 'models/inventory/types';
import { ModelNameEnum } from 'models/types';
import {
  getDateBounds,
  getRawStockLedgerEntries,
  getStockBalanceEntries,
  getStockLedgerEntries,
} from 'reports/inventory/helpers';
import { ValuationMethod } from 'models/inventory/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Date Bound Item';

async function receive(localDateTime: string, quantity: number) {
  const movement = await getStockMovement(
    MovementTypeEnum.MaterialReceipt,
    DateTime.fromISO(localDateTime).toJSDate(),
    [{ item, quantity, rate: 10, to: 'Stores' }],
    fyo
  );
  await movement.sync();
  await movement.submit();
}

test('date-only bounds cover whole local days', (t) => {
  const { from, toExclusive } = getDateBounds('2024-06-01', '2024-06-30');
  t.equal(from, DateTime.fromISO('2024-06-01T00:00').toMillis(), 'from');
  t.equal(
    toExclusive,
    DateTime.fromISO('2024-07-01T00:00').toMillis(),
    'to is the next local midnight'
  );
  t.end();
});

test('Stock Balance counts the whole first and last day', async (t) => {
  await fyo.doc.getNewDoc(ModelNameEnum.Item, getItem(item, 10)).sync();
  await receive('2024-05-31T23:00', 1); // opening
  await receive('2024-06-01T00:30', 2); // first day, early
  await receive('2024-06-30T23:30', 4); // last day, late
  await receive('2024-07-01T00:30', 8); // after the range

  const computed = getStockLedgerEntries(
    await getRawStockLedgerEntries(fyo),
    ValuationMethod.FIFO
  );
  const [balance] = getStockBalanceEntries(computed, {
    item,
    fromDate: '2024-06-01',
    toDate: '2024-06-30',
  });

  t.equal(balance.openingQuantity, 1, 'only the entry before the range');
  t.equal(balance.incomingQuantity, 6, 'early first-day and late last-day');
  t.equal(balance.balanceQuantity, 7, 'closing excludes the next day');
});

closeTestFyo(fyo, __filename);
