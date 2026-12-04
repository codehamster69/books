import { Payment } from 'models/baseModels/Payment/Payment';
import { ModelNameEnum } from 'models/types';
import { getPostDatedCheques } from 'reports/PostDatedCheques/PostDatedCheques';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const customer = 'PDC Customer';

function addDays(days: number) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d;
}

async function pdc(days: number, amount: number, chequeNo: string) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.Payment, {
    party: customer,
    paymentType: 'Receive',
    paymentMethod: 'Cheque',
    amount: fyo.pesa(amount),
    referenceId: chequeNo,
  }) as Payment;
  await doc.runFormulas();
  await doc.set('paymentAccount', 'Cash');
  await doc.set('isPostDated', true);
  await doc.set('referenceDate', addDays(days));
  await doc.sync();
  return doc;
}

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: customer, role: 'Customer' })
    .sync();
  if (!(await fyo.db.exists(ModelNameEnum.PaymentMethod, 'Cheque'))) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.PaymentMethod, { name: 'Cheque', type: 'Bank' })
      .sync();
  }
  t.pass();
});

test('a post-dated cheque needs a cheque date and posts on it', async (t) => {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.Payment, {
    party: customer,
    paymentType: 'Receive',
    paymentMethod: 'Cheque',
    amount: fyo.pesa(10),
  }) as Payment;
  await doc.runFormulas();
  await doc.set('paymentAccount', 'Cash');
  await doc.set('isPostDated', true);
  try {
    await doc.sync();
    t.fail('should need a cheque date');
  } catch (error) {
    t.match(String(error), /cheque date/);
  }

  const future = await pdc(10, 500, '000111');
  t.equal(
    (future.date as Date).toDateString(),
    addDays(10).toDateString(),
    'entry date follows the cheque date'
  );
});

test('a cheque dated in the future cannot be submitted yet', async (t) => {
  const future = await pdc(5, 700, '000222');
  try {
    await future.submit();
    t.fail('should be blocked');
  } catch (error) {
    t.match(String(error), /submit it on or after that date/);
  }
  t.notOk(future.isSubmitted);

  const due = await pdc(0, 300, '000333');
  await due.submit();
  t.ok(due.isSubmitted, 'a cheque dated today can be submitted');
});

test('report lists pending post-dated cheques by date', async (t) => {
  const today = addDays(0);
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(
    2,
    '0'
  )}-${String(today.getDate()).padStart(2, '0')}`;
  const cheques = await getPostDatedCheques(fyo, { today: iso });
  t.deepEqual(
    cheques.map((c) => [c.chequeNo, c.daysToGo, c.direction]),
    [
      ['000222', 5, 'Received'],
      ['000111', 10, 'Received'],
    ],
    'submitted cheques drop off; sorted by cheque date'
  );
  t.equal(cheques[0].status, 'In 5 days');

  const soon = await getPostDatedCheques(fyo, { today: iso, withinDays: 7 });
  t.equal(soon.length, 1, 'due-within filter');
});

closeTestFyo(fyo, __filename);
