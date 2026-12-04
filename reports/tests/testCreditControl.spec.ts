import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { getOverdueBills } from 'reports/OverdueBills/OverdueBills';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Credit Item';
const customer = 'Credit Customer';

async function sale(date: string, rate: number, extra = {}) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: customer,
    date: new Date(date),
    items: [{ item, rate: fyo.pesa(rate), quantity: 1 }],
    ...extra,
  }) as Invoice;
  await doc.runFormulas();
  await doc.sync();
  return doc;
}

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: item, rate: 1, unit: 'Unit' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: customer,
      role: 'Customer',
      creditDays: 30,
      creditLimit: fyo.pesa(1000),
      interestRate: 18,
    })
    .sync();
  t.pass('party with 30 credit days, limit 1000, 18% interest');
});

test('due date defaults to bill date plus credit days', async (t) => {
  const doc = await sale('2026-01-10', 100);
  const due = doc.dueDate as Date;
  t.equal(
    [due.getFullYear(), due.getMonth() + 1, due.getDate()].join('-'),
    '2026-2-9'
  );
  await doc.submit();

  const early = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: customer,
    date: new Date('2026-01-10'),
    items: [{ item, rate: fyo.pesa(1), quantity: 1 }],
  }) as Invoice;
  await early.runFormulas();
  await early.set('dueDate', new Date('2026-01-01'));
  try {
    await early.sync();
    t.fail('due date before bill date should be refused');
  } catch (error) {
    t.match(String(error), /Due Date cannot be before/);
  }
});

test('credit limit blocks a sale over the limit', async (t) => {
  // 100 is outstanding; 900 more is exactly at the limit.
  const atLimit = await sale('2026-01-20', 900);
  await atLimit.submit();
  t.ok(atLimit.isSubmitted, 'sale up to the limit is allowed');

  const over = await sale('2026-01-21', 1);
  try {
    await over.submit();
    t.fail('sale over the limit should be blocked');
  } catch (error) {
    t.match(String(error), /over their credit limit/);
  }
  t.notOk(over.isSubmitted, 'blocked sale stays a draft');
});

test('overdue bills report computes days and interest', async (t) => {
  const bills = await getOverdueBills(fyo, {
    billType: 'Receivable',
    asOfDate: '2026-04-20',
    overdueOnly: true,
  });
  const first = bills.find((b) => b.outstanding === 100);
  t.ok(first, 'first bill listed');
  t.equal(first?.dueDate, '2026-02-09');
  t.equal(first?.daysOverdue, 70);
  t.equal(first?.rate, 18);
  t.equal(Number(first?.interest.toFixed(2)), 3.45, '100 x 18% x 70/365');

  const notYet = await getOverdueBills(fyo, {
    billType: 'Receivable',
    asOfDate: '2026-02-09',
    overdueOnly: true,
  });
  t.equal(notYet.length, 0, 'nothing overdue on the due date itself');

  const custom = await getOverdueBills(fyo, {
    billType: 'Receivable',
    asOfDate: '2026-04-20',
    overdueOnly: false,
    rate: 24,
  });
  t.equal(custom[0].rate, 24, 'filter rate overrides the party rate');
});

closeTestFyo(fyo, __filename);
