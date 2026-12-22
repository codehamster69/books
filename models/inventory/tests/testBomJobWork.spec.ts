import { ModelNameEnum } from 'models/types';
import { getJobWork } from 'reports/JobWork/jobWorkData';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { StockMovement } from '../StockMovement';
import { MovementTypeEnum } from '../types';
import { getItem, getStockMovement } from './helpers';

/**
 * Bills of materials fill a Manufacture from the quantity to make; job
 * work transfers give the ITC-04 sent, received (matched first in, first
 * out to the original challan) and still-away lists.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

async function rejects(t: test.Test, promise: Promise<unknown>, re: RegExp) {
  try {
    await promise;
    t.fail(`expected ${String(re)}`);
  } catch (error) {
    t.match(String(error), re, String(re));
  }
}

test('setup: items, stock and a job worker', async (t) => {
  for (const item of [
    getItem('Wood', 50),
    getItem('Screw', 2),
    getItem('Chair', 0),
  ]) {
    await fyo.doc.getNewDoc('Item', item).sync();
  }
  const receipt = await getStockMovement(
    MovementTypeEnum.MaterialReceipt,
    new Date('2026-04-01'),
    [
      { item: 'Wood', to: 'Stores', quantity: 100, rate: 50 },
      { item: 'Screw', to: 'Stores', quantity: 1000, rate: 2 },
    ],
    fyo
  );
  await receipt.sync();
  await receipt.submit();

  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Polish Works',
      gstin: '29DDDDD0000D1Z5',
      gstType: 'Registered Regular',
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Location, {
      name: 'Polish Works Shop',
      jobWorker: 'Polish Works',
    })
    .sync();
  t.pass();
});

test('bill of materials', async (t) => {
  const bad = fyo.doc.getNewDoc(ModelNameEnum.BillOfMaterials, {
    name: 'Bad',
    item: 'Chair',
    quantity: 1,
    items: [{ item: 'Chair', quantity: 1 }],
  });
  await rejects(t, bad.sync(), /raw material of itself/);

  await fyo.doc
    .getNewDoc(ModelNameEnum.BillOfMaterials, {
      name: 'Chair x2',
      item: 'Chair',
      quantity: 2,
      items: [
        { item: 'Wood', quantity: 5 },
        { item: 'Screw', quantity: 16 },
      ],
    })
    .sync();

  const make = fyo.doc.getNewDoc(ModelNameEnum.StockMovement, {
    date: new Date('2026-04-05'),
    movementType: MovementTypeEnum.Manufacture,
  }) as StockMovement;
  await make.set({
    bom: 'Chair x2',
    fromLocation: 'Stores',
    toLocation: 'Stores',
  });
  await make.set('manufactureQuantity', 6);
  t.deepEqual(
    make.items?.map((row) => [
      row.item,
      row.quantity,
      row.fromLocation ?? null,
      row.toLocation ?? null,
      row.rate?.float,
    ]),
    [
      ['Wood', 15, 'Stores', null, 50],
      ['Screw', 48, 'Stores', null, 2],
      ['Chair', 6, null, 'Stores', 141],
    ],
    'raw materials scaled by 3; chair valued at (750 + 96) / 6'
  );
  await make.sync();
  await make.submit();
  t.equal(await fyo.db.getStockQuantity('Wood', 'Stores'), 85);
  t.equal(await fyo.db.getStockQuantity('Chair', 'Stores'), 6);
});

test('goods move at cost, not at the selling price', async (t) => {
  await (await fyo.doc.getDoc('Item', 'Wood')).setAndSync('rate', fyo.pesa(80));
  const make = fyo.doc.getNewDoc(ModelNameEnum.StockMovement, {
    date: new Date('2026-04-06'),
    movementType: MovementTypeEnum.Manufacture,
  }) as StockMovement;
  await make.set({ bom: 'Chair x2', fromLocation: 'Stores' });
  await make.set('manufactureQuantity', 2);
  t.equal(make.items?.[0].rate?.float, 50, 'wood cost 50 and sells at 80');

  const move = fyo.doc.getNewDoc(ModelNameEnum.StockMovement, {
    date: new Date('2026-04-06'),
    movementType: MovementTypeEnum.MaterialTransfer,
  }) as StockMovement;
  await move.append('items', {});
  await move.items![0].set('item', 'Wood');
  t.equal(move.items![0].rate?.float, 80, 'no location yet');
  await move.items![0].set('quantity', 3);
  await move.items![0].set('fromLocation', 'Stores');
  t.equal(move.items![0].rate?.float, 50);
});

async function transfer(
  date: string,
  from: string,
  to: string,
  quantity: number
) {
  const doc = await getStockMovement(
    MovementTypeEnum.MaterialTransfer,
    new Date(date),
    [{ item: 'Chair', from, to, quantity, rate: 141 }],
    fyo
  );
  await doc.sync();
  await doc.submit();
  return doc.name!;
}

test('job work for ITC-04', async (t) => {
  const first = await transfer('2026-04-10', 'Stores', 'Polish Works Shop', 2);
  const second = await transfer('2026-05-01', 'Stores', 'Polish Works Shop', 3);
  const back = await transfer('2026-06-01', 'Polish Works Shop', 'Stores', 4);

  const data = await getJobWork(fyo, {
    fromDate: '2026-04-01',
    toDate: '2026-09-30',
  });
  t.deepEqual(
    data.sent.map((s) => [s.challan, s.gstin, s.quantity, s.value]),
    [
      [first, '29DDDDD0000D1Z5', 2, 282],
      [second, '29DDDDD0000D1Z5', 3, 423],
    ],
    'goods sent with value'
  );
  t.deepEqual(
    data.received.map((r) => [r.challan, r.quantity, r.originalChallan]),
    [
      [back, 2, first],
      [back, 2, second],
    ],
    'receipt matched to the oldest challans first'
  );
  t.deepEqual(
    data.pending.map((p) => [p.challan, p.quantity, p.overdue]),
    [[second, 1, false]],
    'one chair still away'
  );

  const later = await getJobWork(fyo, {
    fromDate: '2027-04-01',
    toDate: '2027-06-30',
  });
  t.deepEqual(
    [later.sent.length, later.received.length, later.pending[0].overdue],
    [0, 0, true],
    'a year on, the chair is over the limit'
  );
});

closeTestFyo(fyo, __filename);
