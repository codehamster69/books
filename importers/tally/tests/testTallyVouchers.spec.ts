import { readFileSync } from 'fs';
import type { Invoice } from 'models/baseModels/Invoice/Invoice';
import type { Payment } from 'models/baseModels/Payment/Payment';
import path from 'path';
import test from 'tape';
import { DatabaseManager } from 'backend/database/manager';
import { Fyo } from 'fyo';
import { DummyAuthDemux } from 'fyo/tests/helpers';
import { closeTestFyo, setupTestFyo } from 'tests/helpers';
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

let manager: DatabaseManager;
const fyo = new Fyo({
  DatabaseDemux: class extends DatabaseManager {
    constructor() {
      super();
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      manager = this;
    }
  },
  AuthDemux: DummyAuthDemux,
  isTest: true,
  isElectron: false,
});
setupTestFyo(fyo, __filename);

// A failed direct import cancels what it posted (posted vouchers are
// immutable), so "no trace" means no active documents or ledger rows.
const activeNames = (doctype: string) =>
  fyo.db.getAllRaw(doctype, {
    fields: ['name'],
    filters:
      doctype === 'AccountingLedgerEntry'
        ? { reverted: false }
        : { cancelled: false },
  });

const readVoucherMap = async () => {
  const [row] = await fyo.db.getAllRaw('SingleValue', {
    fields: ['value'],
    filters: { parent: 'TallyImport', fieldname: 'voucherMap' },
  });
  return row?.value as string | undefined;
};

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
  t.match(
    byNumber.get('SAL-R')?.reason ?? '',
    /Tally Dr -?\d+\.\d{2}, Cr -?\d+\.\d{2}/,
    'money in fallback reason shows 2 decimals'
  );

  const doc = async (number: string) => {
    const { doctype, name } = byNumber.get(number)!;
    return await fyo.doc.getDoc(doctype, name);
  };
  for (const number of byNumber.keys()) {
    t.equal((await doc(number)).submitted, true, number);
  }
  for (const number of ['SAL-1', 'SAL-2', 'PUR-1', 'CN-1']) {
    t.equal(String((await doc(number)).terms ?? ''), '', `${number} terms`);
  }
  const voucherMap = await readVoucherMap();
  t.deepEqual(
    JSON.parse(voucherMap ?? '{}'),
    Object.fromEntries(
      result.documents.map(({ guid, doctype, name, number }) => [
        guid,
        { doctype, name, number },
      ])
    ),
    'persists the GUID mapping for every imported voucher'
  );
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
    t.equal(payment.referenceId, number);
  }
  t.equal((await doc('SAL-R')).referenceNumber, 'SAL-R');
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

  const beforeOpening = await reconcileTally(
    fyo,
    { ...masters, booksFrom: undefined },
    vouchers,
    { toDate: '2024-03-31' }
  );
  t.ok(
    beforeOpening.rows.every((row) => fyo.pesa(row.difference).isZero()),
    'openings respect the opening journal date'
  );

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
  t.equal(await readVoucherMap(), voucherMap);
  t.end();
});

test('unknown Tally ledger aborts the batch without active documents or postings', async (t) => {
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
    Promise.all(['JournalEntry', 'AccountingLedgerEntry'].map(activeNames));
  const before = await snapshot();
  const voucherMap = await readVoucherMap();
  try {
    await importTallyVouchers(fyo, [good, bad], {});
    t.fail('expected an unknown ledger error');
  } catch (error) {
    t.match(String(error), /Unknown Ledger/i);
  }
  t.deepEqual(await snapshot(), before);
  t.equal(await readVoucherMap(), voucherMap);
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
      ...['JournalEntry', 'Payment', 'AccountingLedgerEntry'].map(activeNames),
      ...['SalesInvoice', 'Party'].map((doctype) =>
        fyo.db.getAllRaw(doctype, { fields: ['name', 'outstandingAmount'] })
      ),
    ]);
  const before = await snapshot();
  const voucherMap = await readVoucherMap();
  // Ledger rows are written in one call per voucher (atomic posting).
  const post = fyo.db.postLedgerEntries.bind(fyo.db);
  let postedPayment = false;
  fyo.db.postLedgerEntries = async (referenceType, name, rows, options) => {
    if (referenceType === 'Payment') postedPayment = true;
    if (referenceType === 'JournalEntry' && !options?.reverse)
      throw new Error('Injected journal posting failure');
    return await post(referenceType, name, rows, options);
  };
  try {
    await importTallyVouchers(fyo, [receipt, journal], {});
    t.fail('expected journal failure');
  } catch (error) {
    t.match(String(error), /Injected journal posting failure/);
  } finally {
    fyo.db.postLedgerEntries = post;
  }
  t.ok(postedPayment, 'receipt posted before journal failure');
  t.deepEqual(await snapshot(), before);
  t.equal(await readVoucherMap(), voucherMap);
  t.end();
});
test('a submission-time posting change aborts and restores invoice outstanding', async (t) => {
  const receipt = {
    ...vouchers.find((v) => v.number === 'REC-1')!,
    guid: 'late-difference',
    number: 'LATE',
  };
  const saleGuid = vouchers.find((v) => v.number === 'SAL-1')!.guid;
  const { name } = JSON.parse((await readVoucherMap()) ?? '{}')[saleGuid] ?? {};
  if (!name) {
    t.fail('expected a mapped invoice for SAL-1');
    return t.end();
  }
  const sale = await fyo.db.get('SalesInvoice', name, ['outstandingAmount']);
  const payments = await activeNames('Payment');
  const post = fyo.db.postLedgerEntries.bind(fyo.db);
  fyo.db.postLedgerEntries = (referenceType, referenceName, entries, options) =>
    post(
      referenceType,
      referenceName,
      referenceType === 'Payment'
        ? entries.map((entry) => ({ ...entry, account: 'Cash' }))
        : entries,
      options
    );
  try {
    await importTallyVouchers(fyo, [receipt]);
    t.fail('expected a posting difference after submission');
  } catch (error) {
    // The planned posting matched Tally, so a change made during submission
    // is a bug: the posted voucher is cancelled rather than replaced.
    t.match(String(error), /Voucher "LATE": Posting differs on City Bank/);
  } finally {
    fyo.db.postLedgerEntries = post;
  }
  t.deepEqual(await activeNames('Payment'), payments);
  const updated = await fyo.db.get('SalesInvoice', name, ['outstandingAmount']);
  t.equal(String(updated.outstandingAmount), String(sale.outstandingAmount));
  t.end();
});
test('sub-cent turnover on the same account survives fallback and concurrent replay', async (t) => {
  const sale = vouchers.find(({ number }) => number === 'SAL-2')!;
  const adjustment = {
    ...sale.ledgerEntries[1],
    ledgerName: 'Round-off Adjustment',
  };
  const voucher = {
    ...sale,
    number: 'EXACT',
    guid: 'same-account-dr-cr',
    ledgerEntries: [
      ...sale.ledgerEntries,
      { ...adjustment, amount: '-0.00000000001' },
      { ...adjustment, amount: '+0.00000000001' },
    ],
  };
  const results = await Promise.all([
    importTallyVouchers(fyo, [voucher]),
    importTallyVouchers(fyo, [voucher]),
  ]);
  t.deepEqual(results.map((r) => r.created).sort(), [0, 1]);
  const [doc] = results.flatMap((r) => r.documents);
  t.equal(doc.doctype, 'JournalEntry');
  t.match(doc.reason ?? '', /Round-off Adjustment/);
  const entries = await fyo.db.getAllRaw('AccountingLedgerEntry', {
    fields: ['debit', 'credit'],
    filters: {
      referenceType: doc.doctype,
      referenceName: doc.name,
      account: adjustment.ledgerName,
    },
  });
  t.deepEqual(entries.map((r) => [r.debit, r.credit]).sort(), [
    ['0.00000000000', '0.00000000001'],
    ['0.00000000001', '0.00000000000'],
  ]);
  t.end();
});

test('legacy invoice, payment and journal references still prevent duplicates', async (t) => {
  const before = (await readVoucherMap())!;
  const voucherMap = JSON.parse(before);
  const legacy = ['SAL-1', 'REC-1', 'JRN-1'].map(
    (number) => vouchers.find((v) => v.number === number)!
  );
  const fields = ['terms', 'referenceId', 'referenceNumber'];
  for (const [i, { guid, number }] of legacy.entries()) {
    const { doctype, name } = voucherMap[guid];
    // Older builds stored the reference on the posted document itself.
    await manager.db!.knex!(doctype)
      .where({ name })
      .update({ [fields[i]]: `tally:${encodeURIComponent(guid)} ${number}` });
    delete voucherMap[guid];
  }
  await fyo.db.update('TallyImport', {
    voucherMap: JSON.stringify(voucherMap),
  });
  const replay = await importTallyVouchers(fyo, legacy);
  t.equal(replay.created, 0);
  t.equal(replay.skippedExisting, legacy.length);
  t.deepEqual(JSON.parse((await readVoucherMap())!), JSON.parse(before));
  t.end();
});

test('voucher map write failure restores voucher postings and the previous map', async (t) => {
  const voucher = {
    ...vouchers.find(({ number }) => number === 'JRN-1')!,
    guid: 'map-write-failure',
    number: 'RB-MAP',
  };
  const before = await readVoucherMap();
  const journals = await activeNames('JournalEntry');
  const postings = await activeNames('AccountingLedgerEntry');
  const update = fyo.db.update.bind(fyo.db);
  let wroteMap = false;
  fyo.db.update = async (doctype, data) => {
    await update(doctype, data);
    if (doctype === 'TallyImport' && 'voucherMap' in data && !wroteMap) {
      wroteMap = true;
      throw new Error('Injected voucher map write failure');
    }
  };
  try {
    await importTallyVouchers(fyo, [voucher]);
    t.fail('expected a voucher map write failure');
  } catch (error) {
    t.match(String(error), /Injected voucher map write failure/);
  } finally {
    fyo.db.update = update;
  }
  t.ok(wroteMap);
  t.equal(await readVoucherMap(), before);
  t.deepEqual(await activeNames('JournalEntry'), journals);
  t.deepEqual(await activeNames('AccountingLedgerEntry'), postings);
  t.end();
});
closeTestFyo(fyo, __filename);
