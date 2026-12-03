import { readFileSync } from 'fs';
import { DateTime } from 'luxon';
import { getNumberSeries } from 'models/helpers';
import path from 'path';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { importTallyMasters } from '../importMasters';
import { parseTallyMasters } from '../masters';
import { decodeTallyBuffer, parseXml } from '../xml';

const fixture = readFileSync(
  path.join(__dirname, 'fixtures', 'masters.xml'),
  'utf8'
);

function readMasters() {
  const encoded = Buffer.from(
    '\uFEFF' + fixture.replace('UTF-8', 'UTF-16'),
    'utf16le'
  );
  return parseTallyMasters(parseXml(decodeTallyBuffer(encoded)));
}

test('Tally XML decodes BOMs, entities, controls, CDATA and attributes', (t) => {
  const source =
    '<?xml version="1.0"?><r a="x&gt;y">&lt;&quot;&apos;&amp;&#x1F642;&#4;\x01&#13;&#10;<![CDATA[<x>&amp;]]><!-- ignored --><leaf /></r>';
  const le = Buffer.from('\uFEFF' + source, 'utf16le');
  const be = Buffer.from(le).swap16();
  for (const buffer of [
    le,
    be,
    Buffer.from('\uFEFF' + source),
    Buffer.from(source),
  ]) {
    t.deepEqual(parseXml(decodeTallyBuffer(buffer)), {
      name: 'r',
      attrs: { a: 'x>y' },
      children: [{ name: 'leaf', attrs: {}, children: [], text: '' }],
      text: '<"\'&🙂\n<x>&amp;',
    });
  }
  t.throws(() => parseXml('<r><s></r>'), /closing tag/i);
  const depth = 20000;
  t.equal(parseXml('<r>'.repeat(depth) + '</r>'.repeat(depth)).name, 'r');
  t.end();
});

test('Tally masters preserve names, amounts, metadata, and stock openings', (t) => {
  const masters = readMasters();
  t.deepEqual(
    [
      masters.groups,
      masters.ledgers,
      masters.units,
      masters.stockGroups,
      masters.stockItems,
    ].map((entries) => entries.length),
    [3, 12, 2, 1, 2]
  );
  t.equal(masters.companyName, 'Fixture & Co.');
  t.equal(masters.booksFrom, '2024-04-01');
  t.equal(masters.groups[2].parent, '');
  t.equal(masters.ledgers[0].name, 'Anders & Sons');
  t.equal(masters.ledgers[0].openingBalance, '-100.10');
  t.deepEqual(masters.ledgers[0].address, [
    '14 Market Road\nSuite 3',
    'Mumbai',
  ]);
  t.equal(masters.ledgers[1].name, 'Beta Retail');
  t.equal(masters.units[1].decimalPlaces, 3);
  t.equal(masters.stockItems[1].openingQuantity, '1.250 Kgs');
  t.equal(masters.stockItems[1].openingValue, '-150.30');
  t.end();
});

test('Tally masters read alternate GSTIN and company export fields', (t) => {
  const xml = `<ENVELOPE><TALLYMESSAGE>
    <COMPANY NAME="Example"><BOOKSFROMDATE>2024-04-01</BOOKSFROMDATE></COMPANY>
    <LEDGER NAME="Legacy"><GSTIN>Legacy GSTIN</GSTIN><STATENAME>Goa</STATENAME></LEDGER>
    <LEDGER NAME="Registered">
      <LEDGSTREGDETAILS.LIST />
      <LEDGSTREGDETAILS.LIST><GSTIN>Nested GSTIN</GSTIN></LEDGSTREGDETAILS.LIST>
    </LEDGER>
  </TALLYMESSAGE></ENVELOPE>`;
  const masters = parseTallyMasters(parseXml(xml));
  t.equal(masters.companyName, 'Example');
  t.equal(masters.booksFrom, '2024-04-01');
  t.deepEqual(
    masters.ledgers.map(({ gstin }) => gstin),
    ['Legacy GSTIN', 'Nested GSTIN']
  );
  t.equal(masters.ledgers[0].state, 'Goa');
  t.end();
});

const balancedFyo = getTestFyo();
setupTestFyo(balancedFyo, __filename);

test('Tally masters import, reconcile against the ledger, and replay safely', async (t) => {
  const fyo = balancedFyo;
  const masters = readMasters();
  const result = await importTallyMasters(fyo, masters);
  t.equal(result.openingDate, '2024-04-01');
  t.equal(result.openingDifference, fyo.pesa(0).store);
  t.equal(result.reconciliation.length, 12);
  t.equal(result.counts.JournalEntryAccount.created, 8);
  t.equal(result.counts.AccountingLedgerEntry.created, 8);
  t.deepEqual(
    result.reconciliation.filter((entry) => entry.mismatch),
    []
  );
  t.equal(result.groupMapping['Sundry Debtors'], 'Accounts Receivable');
  t.equal(result.groupMapping['Sundry Creditors'], 'Accounts Payable');
  t.equal(result.ledgerMapping['Fixed Assets'], 'Fixed Assets (Tally)');
  t.ok(result.warnings.some((warning) => warning.includes('INCOMETAXNUMBER')));
  t.ok(
    result.warnings.some((warning) => warning.includes('Fixed Assets (Tally)'))
  );

  const expected = [
    ['Trade Customers', 'Accounts Receivable', 'Asset', 'Receivable', true],
    ['Local Customers', 'Trade Customers', 'Asset', 'Receivable', true],
    ['Anders & Sons', 'Local Customers', 'Asset', 'Receivable', false],
    ['Wholesale Supply', 'Accounts Payable', 'Liability', 'Payable', false],
    ['City Bank', 'Bank Accounts', 'Asset', 'Bank', false],
    ['Cash', 'Cash In Hand', 'Asset', 'Cash', false],
    ['Owner Capital', 'Capital Account', 'Liability', 'Equity', false],
    ['Output CGST', 'Duties and Taxes', 'Liability', 'Tax', false],
    ['Output SGST', 'Duties and Taxes', 'Liability', 'Tax', false],
    ['Sales', 'Direct Income', 'Income', 'Income Account', false],
    ['Purchases', 'Direct Expenses', 'Expense', 'Expense Account', false],
    [
      'Fixed Assets (Tally)',
      'Indirect Expenses',
      'Expense',
      'Expense Account',
      false,
    ],
    ['Profit & Loss A/c', 'Equity', 'Equity', 'Equity', false],
  ] as const;
  for (const [name, parent, root, type, isGroup] of expected) {
    const account = await fyo.db.get('Account', name);
    t.deepEqual(
      [
        account.parentAccount,
        account.rootType,
        account.accountType,
        account.isGroup,
      ],
      [parent, root, type, isGroup],
      name
    );
  }

  const party = await fyo.db.get('Party', 'Anders & Sons');
  t.equal(party.defaultAccount, 'Anders & Sons');
  t.equal(party.role, 'Customer');
  t.equal(party.taxId, undefined);
  t.equal(party.gstin, '27AAPFU0939F1ZV');
  t.equal(party.gstType, 'Registered Regular');
  t.equal(party.email, 'office@example.com');
  t.equal(party.phone, '+919876543210');
  const address = await fyo.db.get('Address', party.address as string);
  t.equal(address.state, 'Maharashtra');
  t.equal(address.postalCode, '400001');
  t.equal(address.addressLine2, 'Mumbai');
  const supplier = await fyo.db.get('Party', 'Wholesale Supply');
  t.equal(supplier.role, 'Supplier');
  t.equal(supplier.defaultAccount, 'Wholesale Supply');
  t.equal(supplier.gstType, 'Unregistered');

  t.equal((await fyo.db.get('UOM', 'Nos')).isWhole, true);
  t.equal((await fyo.db.get('UOM', 'Kgs')).isWhole, false);
  const item = await fyo.db.get('Item', 'Steel Wire');
  t.equal(item.unit, 'Kgs');
  t.equal(item.itemGroup, 'Workshop Supplies');
  t.equal(item.hsnCode, '7217');
  t.equal(item.incomeAccount, 'Sales');
  t.equal(item.expenseAccount, 'Cost of Goods Sold');
  t.deepEqual(result.stockOpenings[1], {
    name: 'Steel Wire',
    quantity: '1.250 Kgs',
    value: '-150.30',
  });

  const journals = await fyo.db.getAll('JournalEntry');
  t.equal(journals.length, 1);
  const journal = await fyo.doc.getDoc(
    'JournalEntry',
    result.openingJournalEntry!
  );
  t.equal(journal.entryType, 'Opening Entry');
  t.equal(journal.numberSeries, getNumberSeries('JournalEntry', fyo));
  t.equal(journal.submitted, true);
  t.equal(DateTime.fromJSDate(journal.date as Date).toISODate(), '2024-04-01');
  t.equal(journal.getSum('accounts', 'debit'), 180.3);
  t.equal(journal.getSum('accounts', 'credit'), 180.3);
  const rows = await fyo.db.getAllRaw('JournalEntryAccount', {
    fields: ['account', 'debit', 'credit'],
    filters: { parent: result.openingJournalEntry! },
  });
  t.equal(rows.length, 8);
  for (const ledger of masters.ledgers.filter(
    (entry) => !fyo.pesa(entry.openingBalance).isZero()
  )) {
    const amount = fyo.pesa(ledger.openingBalance);
    const row = rows.find(
      (entry) => entry.account === result.ledgerMapping[ledger.name]
    );
    t.equal(
      row?.debit,
      (amount.lt(0) ? amount.abs() : fyo.pesa(0)).store,
      ledger.name
    );
    t.equal(
      row?.credit,
      (amount.gt(0) ? amount : fyo.pesa(0)).store,
      ledger.name
    );
  }

  const nextDayJournal = fyo.doc.getNewDoc('JournalEntry', {
    entryType: 'Journal Entry',
    date: DateTime.fromISO(result.openingDate).plus({ days: 1 }).toJSDate(),
    accounts: [
      { account: 'Cash', debit: fyo.pesa(1) },
      { account: 'Owner Capital', credit: fyo.pesa(1) },
    ],
  });
  await nextDayJournal.sync();
  await nextDayJournal.submit();

  const replay = await importTallyMasters(fyo, masters);
  t.ok(Object.values(replay.counts).every((counts) => counts.created === 0));
  t.equal(replay.openingJournalEntry, result.openingJournalEntry);
  t.equal(replay.counts.Address.skippedExisting, 1);
  t.equal(replay.counts.JournalEntryAccount.skippedExisting, 8);
  t.deepEqual(
    replay.reconciliation,
    result.reconciliation,
    'reconciliation excludes postings dated the next day'
  );
  t.equal(await fyo.db.count('JournalEntry'), 2);
  t.equal(await fyo.db.count('AccountingLedgerEntry'), 10);

  // A changed source amount must show a mismatch against the persisted ledger.
  masters.ledgers[0].openingBalance = '-101.10';
  const changed = await importTallyMasters(fyo, masters);
  t.deepEqual(
    changed.reconciliation
      .filter((entry) => entry.mismatch)
      .map((entry) => entry.tallyName),
    ['Anders & Sons']
  );
  t.end();
});

closeTestFyo(balancedFyo, __filename);

const unbalancedFyo = getTestFyo();
setupTestFyo(unbalancedFyo, __filename);

test('Tally masters balance on Temporary Opening and use Suspense for a missing parent', async (t) => {
  const fyo = unbalancedFyo;
  const masters = readMasters();
  masters.ledgers = masters.ledgers.filter(
    (ledger) => ledger.name !== 'Owner Capital'
  );
  masters.ledgers.find((ledger) => ledger.name === 'City Bank')!.parent =
    'Missing Group';
  masters.groups.push(
    { name: 'Reserves & Surplus', parent: 'Capital Account' },
    { name: 'Branch / Divisions', parent: '' },
    { name: 'Regional Overdrafts', parent: 'Bank OD A/c' }
  );
  const result = await importTallyMasters(fyo, masters, {
    openingDate: '2024-05-12',
  });
  t.equal(result.openingDate, '2024-05-12');
  t.equal(result.openingDifference, fyo.pesa(-130).store);
  t.ok(result.warnings.some((warning) => warning.includes('Missing Group')));
  t.ok(
    result.warnings.some((warning) => warning.includes('Temporary Opening'))
  );
  t.equal(
    (await fyo.db.get('Account', 'City Bank')).parentAccount,
    'Suspense A/c'
  );
  t.equal(
    (await fyo.db.get('Account', 'Suspense A/c')).parentAccount,
    'Current Liabilities'
  );
  t.deepEqual(
    result.reconciliation.filter((entry) => entry.mismatch),
    []
  );
  const reserves = result.groupMapping['Reserves & Surplus'];
  t.equal(reserves, 'Reserves and Surplus (Tally)');
  t.equal(
    (await fyo.db.get('Account', reserves)).parentAccount,
    'Capital Account'
  );
  t.equal(
    (await fyo.db.get('Account', 'Branch / Divisions')).parentAccount,
    'Current Liabilities'
  );
  const overdrafts = await fyo.db.get('Account', 'Regional Overdrafts');
  t.equal(overdrafts.parentAccount, 'Loans (Liabilities)');
  t.equal(overdrafts.accountType, 'Bank');
  const [row] = await fyo.db.getAllRaw('AccountingLedgerEntry', {
    fields: ['credit', 'debit'],
    filters: {
      account: 'Temporary Opening',
      referenceName: result.openingJournalEntry!,
    },
  });
  t.equal(row.credit, fyo.pesa(130).store);
  t.equal(row.debit, fyo.pesa(0).store);
  t.end();
});

closeTestFyo(unbalancedFyo, __filename);

const rollbackFyo = getTestFyo();
setupTestFyo(rollbackFyo, __filename);

test('Tally masters reverse a failed opening posting and remove unposted records', async (t) => {
  const fyo = rollbackFyo;
  // Posted documents are immutable, so a journal whose posting fails midway is
  // cancelled (reversing its ledger entries) rather than deleted. The accounts
  // it references stay; every other inserted master is removed.
  const removable = ['UOM', 'ItemGroup', 'Item', 'Address', 'Party'];
  const countDocs = () =>
    Promise.all(removable.map((doctype) => fyo.db.count(doctype)));
  const before = await countDocs();
  const post = fyo.db.postLedgerEntries.bind(fyo.db);
  fyo.db.postLedgerEntries = (type, name, rows, options) =>
    post(
      type,
      name,
      rows.map((row, index) =>
        index === 1 ? { ...row, account: 'Nonexistent opening account' } : row
      ),
      options
    );
  try {
    await importTallyMasters(fyo, readMasters());
    t.fail('expected posting failure');
  } catch (error) {
    t.match(String(error), /FOREIGN KEY constraint failed/);
  } finally {
    fyo.db.postLedgerEntries = post;
  }
  t.deepEqual(await countDocs(), before);
  const journals = await fyo.db.getAll('JournalEntry', {
    fields: ['name', 'submitted', 'cancelled'],
  });
  t.equal(journals.length, 1);
  t.ok(journals[0].submitted && journals[0].cancelled);
  t.equal(
    await fyo.db.count('AccountingLedgerEntry', {
      filters: { referenceName: journals[0].name as string, reverted: false },
    }),
    0
  );

  const retry = await importTallyMasters(fyo, readMasters());
  t.ok(retry.openingJournalEntry);
  t.notEqual(retry.openingJournalEntry, journals[0].name);
  t.deepEqual(
    retry.reconciliation.filter((entry) => entry.mismatch),
    []
  );
  t.end();
});

closeTestFyo(rollbackFyo, __filename);

const zeroFyo = getTestFyo();
setupTestFyo(zeroFyo, __filename);

test('zero openings reconcile at the default Indian fiscal-year start without a journal', async (t) => {
  const masters = readMasters();
  delete masters.booksFrom;
  masters.ledgers.forEach((ledger) => {
    ledger.openingBalance = '0';
  });
  const [first, replay] = await Promise.all([
    importTallyMasters(zeroFyo, masters),
    importTallyMasters(zeroFyo, masters),
  ]);
  const today = DateTime.now().setZone('Asia/Kolkata');
  const year = today.minus({ months: 3 }).year;
  t.equal(first.openingDate, `${year}-04-01`);
  t.equal(first.openingJournalEntry, undefined);
  t.equal(first.counts.JournalEntry.created, 0);
  t.equal(first.counts.JournalEntryAccount.created, 0);
  t.equal(first.counts.AccountingLedgerEntry.created, 0);
  t.equal(await zeroFyo.db.count('JournalEntry'), 0);
  t.equal(first.reconciliation.length, masters.ledgers.length);
  t.deepEqual(
    first.reconciliation.filter((entry) => entry.mismatch),
    []
  );
  t.equal(replay.openingJournalEntry, undefined);
  t.ok(Object.values(replay.counts).every(({ created }) => created === 0));
  try {
    await zeroFyo.doc
      .getNewDoc('JournalEntry', { entryType: 'Opening Entry', accounts: [] })
      .sync();
    t.fail('ordinary opening journals require account entries');
  } catch (error) {
    t.match(String(error), /Value missing for Account Entries/);
  }
  t.end();
});

closeTestFyo(zeroFyo, __filename);
