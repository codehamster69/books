import { readFileSync } from 'fs';
import type { Invoice } from 'models/baseModels/Invoice/Invoice';
import type { Payment } from 'models/baseModels/Payment/Payment';
import path from 'path';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { importTallyMasters } from '../importMasters';
import { importTallyVouchers, reconcileTally } from '../importVouchers';
import { parseTallyMasters } from '../masters';
import { parseTallyVouchers } from '../vouchers';
import { decodeTallyBuffer, parseXml } from '../xml';

function fixture(name: string) {
  return parseXml(
    decodeTallyBuffer(readFileSync(path.join(__dirname, 'fixtures', name)))
  );
}

const source = fixture('vouchers.xml');
const masters = parseTallyMasters(fixture('masters.xml'));
// This Day Book includes the supplemental ledger and voucher type masters.
masters.ledgers.push(...parseTallyMasters(source).ledgers);
const vouchers = parseTallyVouchers(source);

test('Day Book parser preserves amounts, units, aliases and bill references', (t) => {
  t.equal(vouchers.length, 11);
  const sale = vouchers.find(({ number }) => number === 'SAL-1')!;
  t.deepEqual(
    [sale.type, sale.baseType, sale.date],
    ['GST Sale', 'Sales', '2024-04-02']
  );
  t.deepEqual(
    sale.inventoryEntries.map(({ quantity, rate, amount }) => [
      quantity,
      rate,
      amount,
    ]),
    [
      ['10', '75.00', '750.00'],
      ['2.500', '100.00', '250.00'],
    ]
  );
  const receipt = vouchers.find(({ number }) => number === 'REC-1')!;
  t.deepEqual(receipt.ledgerEntries[1].billAllocations, [
    { name: 'SAL-1', billType: 'Agst Ref', amount: '200.00' },
  ]);
  const alternate = vouchers.find(({ number }) => number === 'SAL-2')!;
  t.equal(alternate.ledgerEntries.length, 2);
  t.equal(
    alternate.inventoryEntries[0].accountingAllocations[0].ledgerName,
    'Sales'
  );
  t.end();
});

test('voucher types from a separate masters export resolve before VCHTYPE fallback', (t) => {
  const metadata = parseTallyMasters(
    parseXml(
      '<TALLYMESSAGE><VOUCHERTYPE NAME="Retail"><PARENT>Sales</PARENT></VOUCHERTYPE></TALLYMESSAGE>'
    )
  );
  const custom = parseXml(
    '<TALLYMESSAGE><VOUCHER VCHTYPE="Journal"><DATE>20240405</DATE><VOUCHERTYPENAME>Retail</VOUCHERTYPENAME></VOUCHER></TALLYMESSAGE>'
  );
  t.equal(
    parseTallyVouchers(custom, metadata.voucherTypes)[0].baseType,
    'Sales'
  );
  t.equal(parseTallyVouchers(custom)[0].baseType, 'Journal');
  t.end();
});

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

test('voucher import submits matching invoices and payments, preserves exact journals, and reconciles', async (t) => {
  await fyo.singles.AccountingSettings!.setAndSync({
    enablePartialPayment: true,
  });
  const mapping = await importTallyMasters(fyo, masters);
  const result = await importTallyVouchers(fyo, vouchers, { mapping });
  const byNumber = new Map(result.documents.map((doc) => [doc.number, doc]));
  t.deepEqual(
    Object.fromEntries(
      result.documents.map(({ number, doctype }) => [number, doctype])
    ),
    {
      'SAL-1': 'SalesInvoice',
      'SAL-2': 'SalesInvoice',
      'PUR-1': 'PurchaseInvoice',
      'SAL-R': 'JournalEntry',
      'REC-1': 'Payment',
      'PAY-1': 'Payment',
      'CON-1': 'JournalEntry',
      'JRN-1': 'JournalEntry',
      'CN-1': 'SalesInvoice',
    }
  );
  t.equal(result.created, 9);
  t.deepEqual(result.skipped.map(({ number }) => number).sort(), [
    'CANCEL-1',
    'MEMO-1',
  ]);
  t.ok(result.warnings.some((warning) => warning.includes('SAL-R')));
  t.match(byNumber.get('SAL-R')?.reason ?? '', /round|post|discrep|mismatch/i);

  const doc = async (number: string) => {
    const { doctype, name } = byNumber.get(number)!;
    return await fyo.doc.getDoc(doctype, name);
  };
  for (const number of byNumber.keys()) {
    t.equal((await doc(number)).submitted, true, number);
  }
  const sale = (await doc('SAL-1')) as Invoice;
  t.equal(sale.grandTotal?.store, fyo.pesa(1180).store);
  t.equal(sale.outstandingAmount?.store, fyo.pesa(980).store);
  t.deepEqual(
    sale.items?.map(({ tax, account }) => [tax, account]),
    [
      ['GST-18', 'Sales'],
      ['GST-18', 'Sales'],
    ]
  );
  t.deepEqual(
    Object.fromEntries(
      sale.taxes!.map(({ account, amount }) => [account, amount!.store])
    ),
    {
      CGST: fyo.pesa(90).store,
      SGST: fyo.pesa(90).store,
    }
  );

  const interstate = (await doc('SAL-2')) as Invoice;
  t.equal(interstate.grandTotal?.store, fyo.pesa(236).store);
  t.equal(interstate.items?.[0].tax, 'IGST-18');
  t.equal(interstate.taxes?.[0].amount?.store, fyo.pesa(36).store);
  const credit = (await doc('CN-1')) as Invoice;
  t.equal(credit.isReturn, true);
  t.equal(credit.returnAgainst, interstate.name);
  t.equal(credit.grandTotal?.store, fyo.pesa(-118).store);

  const purchase = (await doc('PUR-1')) as Invoice;
  t.equal(purchase.items?.[0].account, 'Purchases');
  t.equal(purchase.grandTotal?.store, fyo.pesa(250).store);
  t.equal(purchase.outstandingAmount?.store, fyo.pesa(100).store);
  for (const [number, direction, invoice] of [
    ['REC-1', 'Receive', sale],
    ['PAY-1', 'Pay', purchase],
  ] as const) {
    const payment = (await doc(number)) as Payment;
    t.equal(payment.paymentType, direction);
    t.equal(
      direction === 'Receive' ? payment.paymentAccount : payment.account,
      'City Bank'
    );
    t.equal(payment.for?.[0].referenceName, invoice.name);
    t.ok(payment.referenceId?.includes(number));
  }
  t.ok(String((await doc('SAL-R')).referenceNumber).includes('SAL-R'));
  t.match(String((await doc('CON-1')).entryType), /^(Bank|Cash) Entry$/);
  t.equal((await doc('JRN-1')).entryType, 'Journal Entry');

  const rec = await reconcileTally(fyo, masters, vouchers, {
    toDate: '2024-04-30',
  });
  t.equal(rec.rows.length, masters.ledgers.length);
  t.equal(rec.ok, true);
  t.equal(rec.counts['GST Sale'].SalesInvoice, 1);
  t.deepEqual(
    rec.fallbacks.map((row) => row.number),
    ['SAL-R']
  );
  t.equal(rec.skipped.length, 2);
  const changedMasters = {
    ...masters,
    ledgers: masters.ledgers.map((row) =>
      row.name === 'CGST' ? { ...row, closingBalance: '89.99' } : row
    ),
  };
  const discrepancy = await reconcileTally(fyo, changedMasters, vouchers, {
    toDate: '2024-04-30',
  });
  t.equal(discrepancy.ok, false);
  t.deepEqual(
    discrepancy.rows.filter((row) => !row.ok).map((row) => row.tallyName),
    ['CGST']
  );
  t.deepEqual(
    rec.rows.filter((row) => !row.ok || !fyo.pesa(row.difference).isZero()),
    []
  );
  t.equal(rec.totals.debit, rec.totals.credit, 'trial balance');
  for (const [ledger, closing] of [
    ['City Bank', '-105'],
    ['Beta Retail', '-138.2'],
    ['Fixed Assets', '-12'],
    ['Sales', '1200.2'],
  ]) {
    t.equal(
      rec.rows.find((row) => row.tallyName === ledger)?.ledra,
      fyo.pesa(closing).store,
      ledger
    );
  }
  const cutoff = await reconcileTally(fyo, masters, vouchers, {
    toDate: '2024-04-02',
  });
  const cashAtCutoff = cutoff.rows.find(
    (row) => row.tallyName === 'City Bank'
  )!;
  t.equal(cashAtCutoff.ledra, fyo.pesa(-250).store);
  t.equal(cashAtCutoff.difference, fyo.pesa(0).store);

  const deleted = parseTallyVouchers(
    parseXml(
      '<TALLYMESSAGE><VOUCHER><VOUCHERNUMBER>DELETED-1</VOUCHERNUMBER><ISDELETED>Yes</ISDELETED></VOUCHER></TALLYMESSAGE>'
    )
  );
  const ignored = await importTallyVouchers(fyo, deleted, {});
  t.equal(ignored.created, 0);
  t.match(ignored.skipped[0].reason, /deleted/i);

  const countDocs = () =>
    Promise.all(
      [
        'SalesInvoice',
        'PurchaseInvoice',
        'Payment',
        'JournalEntry',
        'AccountingLedgerEntry',
      ].map((doctype) => fyo.db.count(doctype))
    );
  const before = await countDocs();
  const replay = await importTallyVouchers(fyo, vouchers, {});
  t.equal(replay.created, 0);
  t.equal(replay.skippedExisting, 9);
  t.deepEqual(await countDocs(), before);
  t.end();
});

test('unknown Tally ledger aborts the batch without new documents or postings', async (t) => {
  const journal = vouchers.find(({ number }) => number === 'JRN-1')!;
  const good = { ...journal, guid: 'rollback-good', number: 'RB-1' };
  const bad = {
    ...journal,
    guid: 'rollback-bad',
    number: 'RB-2',
    ledgerEntries: journal.ledgerEntries.map((line, i) =>
      i ? { ...line, ledgerName: 'Unknown Ledger' } : line
    ),
  };
  const snapshot = async () =>
    Promise.all(
      ['JournalEntry', 'JournalEntryAccount', 'AccountingLedgerEntry'].map(
        (doctype) => fyo.db.getAllRaw(doctype, { fields: ['name'] })
      )
    );
  const before = await snapshot();
  try {
    await importTallyVouchers(fyo, [good, bad], {});
    t.fail('expected an unknown ledger error');
  } catch (error) {
    t.match(String(error), /Unknown Ledger/i);
  }
  t.deepEqual(await snapshot(), before);
  t.end();
});
test('failed posting restores a previously imported bill after a new receipt settled it', async (t) => {
  const receipt = {
    ...vouchers.find(({ number }) => number === 'REC-1')!,
    number: 'RB-PAY',
    guid: 'rollback-pay',
    date: '2024-04-12',
  };
  const journal = {
    ...vouchers.find(({ number }) => number === 'JRN-1')!,
    number: 'RB-JE',
    guid: 'rollback-je',
    date: '2024-04-13',
  };
  const snapshot = () =>
    Promise.all([
      ...[
        'JournalEntry',
        'JournalEntryAccount',
        'Payment',
        'PaymentFor',
        'AccountingLedgerEntry',
      ].map((doctype) => fyo.db.getAllRaw(doctype, { fields: ['name'] })),
      ...['SalesInvoice', 'Party'].map((doctype) =>
        fyo.db.getAllRaw(doctype, { fields: ['name', 'outstandingAmount'] })
      ),
    ]);
  const before = await snapshot();
  const insert = fyo.db.insert.bind(fyo.db);
  let postedPayment = false;
  fyo.db.insert = async (doctype, data) => {
    if (doctype === 'AccountingLedgerEntry') {
      if (data.referenceType === 'Payment') postedPayment = true;
      if (data.referenceType === 'JournalEntry')
        throw new Error('Injected journal posting failure');
    }
    return await insert(doctype, data);
  };
  try {
    await importTallyVouchers(fyo, [receipt, journal], {});
    t.fail('expected journal failure');
  } catch (error) {
    t.match(String(error), /Injected journal posting failure/);
  } finally {
    fyo.db.insert = insert;
  }
  t.ok(postedPayment, 'receipt posted before journal failure');
  t.deepEqual(await snapshot(), before);
  t.end();
});
closeTestFyo(fyo, __filename);
