import { Fyo } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { ModelNameEnum } from 'models/types';
import { TrialBalance } from 'reports/TrialBalance/TrialBalance';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { unitsFromDecimal } from 'utils/exactMoney';
import { Invoice } from '../Invoice/Invoice';

const seeds = [42, 509, 20260401, 0x5eed1234];
const customer = 'Ledger Sequence Customer';
const supplier = 'Ledger Sequence Supplier';

type InvoiceSchema = ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice;

type LedgerStep = { action: string; change: bigint };

function seededRandomInt(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * limit);
  };
}

function randomAmount(precision: 2 | 11, randomInt: (limit: number) => number) {
  const whole = randomInt(100) + 1;
  const digits = Array.from({ length: precision - 1 }, () =>
    randomInt(10)
  ).join('');
  return `${whole}.${digits}${randomInt(9) + 1}`;
}

async function post(doc: Doc) {
  await doc.sync();
  await doc.submit();
}

async function postPayment(invoice: Invoice) {
  await invoice.load();
  const payment = invoice.getPayment();
  if (!payment) {
    throw new Error(`Expected payment for ${invoice.name!}`);
  }
  await post(payment);
  return payment;
}

async function* invoiceSequence(
  fyo: Fyo,
  schema: InvoiceSchema,
  amount: string,
  item: string,
  quantity: number
): AsyncGenerator<LedgerStep> {
  const units = unitsFromDecimal(amount) * BigInt(quantity);
  const isSale = schema === ModelNameEnum.SalesInvoice;
  const makeInvoice = () =>
    fyo.doc.getNewDoc(schema, {
      party: isSale ? customer : supplier,
      account: isSale ? 'Debtors' : 'Creditors',
      items: [{ item, rate: fyo.pesa(amount), quantity }],
    }) as Invoice;
  const invoice = makeInvoice();
  await post(invoice);
  yield { action: `submit ${schema}`, change: units };

  const payment = await postPayment(invoice);
  yield { action: `submit ${schema} payment`, change: units };

  await payment.cancel();
  yield { action: `cancel ${schema} payment`, change: -units };

  await invoice.load();
  const returned = await invoice.getReturnDoc();
  if (!returned) {
    throw new Error(`Expected return for ${invoice.name!}`);
  }
  // A return posts the original's entries on the opposite sides, so the
  // posted totals grow; cancelling it takes them back out.
  await post(returned);
  yield { action: `submit ${schema} return`, change: units };

  await returned.cancel();
  yield { action: `cancel ${schema} return`, change: -units };

  // Invoices with linked returns cannot be cancelled. Use another invoice
  // to exercise cancellation of the invoice and its still-active payment.
  const paidInvoice = makeInvoice();
  await post(paidInvoice);
  yield { action: `submit second ${schema}`, change: units };

  await postPayment(paidInvoice);
  yield { action: `pay second ${schema}`, change: units };

  await paidInvoice.cancel();
  yield {
    action: `cancel second ${schema} and its payment`,
    change: -2n * units,
  };
}

async function* journalSequence(
  fyo: Fyo,
  amount: string
): AsyncGenerator<LedgerStep> {
  const units = unitsFromDecimal(amount);
  const journal = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    accounts: [
      { account: 'Cash', debit: fyo.pesa(amount), credit: fyo.pesa(0) },
      { account: 'Sales', debit: fyo.pesa(0), credit: fyo.pesa(amount) },
    ],
  });
  await post(journal);
  yield { action: `submit journal for ${amount}`, change: units };

  await journal.cancel();
  yield { action: `cancel journal for ${amount}`, change: -units };
}

for (const [index, seed] of seeds.entries()) {
  const fyo = getTestFyo();
  setupTestFyo(fyo, __filename);

  test(`ledger integrity after every posting and cancellation (seed ${seed})`, async (t) => {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, { name: customer, role: 'Customer' })
      .sync();
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, { name: supplier, role: 'Supplier' })
      .sync();
    const randomInt = seededRandomInt(seed);
    const sequences = [
      journalSequence(fyo, randomAmount(2, randomInt)),
      journalSequence(fyo, randomAmount(11, randomInt)),
    ];
    const schemas = [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
    ] as const;

    for (const [offset, schema] of schemas.entries()) {
      const amount = randomAmount(
        (index + offset) % 2 === 0 ? 2 : 11,
        randomInt
      );
      const item = `Ledger Sequence ${seed} ${schema}`;
      await fyo.doc
        .getNewDoc(ModelNameEnum.Item, {
          name: item,
          rate: fyo.pesa(amount),
          unit: 'Unit',
          for: 'Both',
          trackItem: false,
        })
        .sync();
      sequences.push(
        invoiceSequence(fyo, schema, amount, item, randomInt(4) + 1)
      );
    }

    const trialBalance = new TrialBalance(fyo);
    trialBalance.fromDate = '2000-01-01';
    trialBalance.toDate = '2099-12-31';
    let expected = 0n;
    let step = 0;

    // Interleave independent workflows while preserving each document's dependencies.
    while (sequences.length) {
      const next = randomInt(sequences.length);
      const result = await sequences[next].next();
      if (result.done) {
        sequences.splice(next, 1);
        continue;
      }

      const { action, change } = result.value;
      const label = `step ${++step} ${action}`;
      expected += change;
      await trialBalance.initialize();
      let debit = 0n;
      let credit = 0n;
      for (const ranges of (
        await trialBalance._getGroupedByDateRanges()
      ).values()) {
        for (const totals of ranges.values()) {
          debit += totals.debit;
          credit += totals.credit;
        }
      }

      t.equal(debit, credit, `${label}: trial balance balances exactly`);
      t.equal(
        debit,
        expected,
        `${label}: exact posted total reflects the action`
      );
      t.deepEqual(
        await fyo.db.getLedgerIntegrityIssues(),
        [],
        `${label}: ledger is consistent`
      );
    }

    t.equal(step, 20, 'executed both invoice and journal workflows');
  });

  closeTestFyo(fyo, __filename);
}
