import { DatabaseManager } from 'backend/database/manager';
import { Fyo } from 'fyo';
import test from 'tape';
import { closeTestFyo, setupTestFyo } from 'tests/helpers';
import { runTallyImport } from '../../tally/runTallyImport';
import { convertBusy } from '../convert';
import type { BusyRow, BusyYear } from '../convert';

// A made-up Busy company shaped like the tables in db1YYYY.bds files.
const master = (
  Code: number,
  MasterType: number,
  Name: string,
  ParentGrp = 0,
  extra: BusyRow = {}
): BusyRow => ({ Code, MasterType, Name, ParentGrp, CM1: 0, ...extra });

const masters: BusyRow[] = [
  master(101, 1, 'Capital Account'),
  master(108, 1, 'Profit & Loss'),
  master(111, 1, 'Cash-in-hand'),
  master(112, 1, 'Bank Accounts'),
  master(116, 1, 'Sundry Debtors'),
  master(117, 1, 'Sundry Creditors'),
  master(118, 1, 'Duties & Taxes'),
  master(122, 1, 'Purchase'),
  master(123, 1, 'Sale'),
  master(125, 1, 'Expenses (Indirect/Admn.)'),
  master(200, 1, 'Branch Debtors', 116),
  master(1001, 2, 'Cash', 111),
  master(1002, 2, 'Union Bank', 112),
  master(1003, 2, 'Sales', 123),
  master(1004, 2, 'Purchase', 122),
  master(1005, 2, 'CGST', 118),
  master(1006, 2, 'SGST', 118),
  master(1007, 2, 'Asha Traders', 200),
  master(1008, 2, 'Profit & Loss', 108),
  master(1009, 2, 'Office Rent Paid', 125),
  master(1010, 2, 'Capital Fund', 101),
  master(1011, 2, 'Mehta Steel', 117),
  master(1012, 2, 'SGST Input @9%', 118),
  master(1013, 2, 'CGST Output (RCM)', 118),
  master(2001, 8, 'Pcs.'),
  master(2002, 8, 'Kgs.'),
  master(3001, 5, 'Hardware'),
  master(3002, 5, 'Bolts', 3001),
  master(4001, 6, 'Steel Bolt', 3002, { CM1: 2001, HSNCode: '7318' }),
  master(4002, 6, 'Wire', 3001, { CM1: 2002, HSNCode: '7217' }),
  master(5056, 56, 'Rajasthan'),
];

const addresses: BusyRow[] = [
  {
    MasterCode: 1007,
    Address1: '12 Market Road',
    Address2: '',
    GSTNo: '08abcde1234f1z5',
    StateCodeLong: 5056,
    PINCode: '333001',
    Mobile: '9000000000',
    ITPAN: 'ABCDE1234F',
  },
];

const ledgerLine = (
  VchCode: number,
  SrNo: number,
  code: number,
  v: number
) => ({
  VchCode,
  RecType: 1,
  SrNo,
  MasterCode1: code,
  Value1: v,
});

const year2023: BusyYear = {
  file: 'db12023.bds',
  yearStart: '2023-04-01',
  masters,
  addresses,
  folio: [
    { MasterCode: 1001, D1: -5000 },
    { MasterCode: 1010, D1: 5000 },
    { MasterCode: 4001, D1: 10, D3: 500 },
  ],
  vouchers: [
    {
      VchCode: 1,
      VchType: 9,
      Date: new Date('2023-05-10'),
      VchNo: ' 1/23 ',
      MasterCode1: 1007,
    },
    {
      VchCode: 2,
      VchType: 14,
      Date: new Date('2023-05-20'),
      VchNo: '',
      MasterCode1: 1007,
    },
    {
      VchCode: 3,
      VchType: 19,
      Date: new Date('2023-06-01'),
      VchNo: '',
      MasterCode1: 1001,
    },
    {
      VchCode: 4,
      VchType: 15,
      Date: new Date('2023-06-02'),
      VchNo: '',
      MasterCode1: 1002,
    },
    {
      VchCode: 5,
      VchType: 12,
      Date: new Date('2023-06-03'),
      VchNo: 'SO-1',
      MasterCode1: 1007,
    },
  ],
  lines: [
    ledgerLine(1, 1, 1007, -1180),
    ledgerLine(1, 2, 1003, 1000),
    ledgerLine(1, 3, 1005, 90),
    ledgerLine(1, 4, 1006, 90),
    {
      VchCode: 1,
      RecType: 2,
      SrNo: 1,
      MasterCode1: 4001,
      Value1: -10,
      Value3: -1000,
      D2: 100,
      CM2: 2001,
    },
    // A bill sundry line; its posting is already in the ledger lines.
    { VchCode: 1, RecType: 3, SrNo: 1, MasterCode1: 9999, Value1: 180 },
    ledgerLine(2, 1, 1002, -1180),
    ledgerLine(2, 2, 1007, 1180),
    { ...ledgerLine(3, 1, 1009, -300), ShortNar: 'June rent' },
    ledgerLine(3, 2, 1001, 300),
    ledgerLine(4, 1, 1002, -1000),
    ledgerLine(4, 2, 1001, 1000),
    {
      VchCode: 5,
      RecType: 2,
      SrNo: 1,
      MasterCode1: 4002,
      Value1: -2.5,
      Value3: -250,
      D2: 100,
      CM2: 2002,
    },
  ],
  otherInfo: [{ VchCode: 1, Narration1: 'Bolts sold', Narration2: '' }],
};

const year2024: BusyYear = {
  file: 'db12024.bds',
  yearStart: '2024-04-01',
  masters,
  addresses,
  folio: [
    { MasterCode: 1001, D1: -3700 },
    // Busy's carried balance differs from what the vouchers give (-2180).
    { MasterCode: 1002, D1: -2000 },
    { MasterCode: 1010, D1: 5000 },
    { MasterCode: 1008, D1: -910 },
  ],
  vouchers: [
    {
      VchCode: 1,
      VchType: 2,
      Date: new Date('2024-06-01'),
      VchNo: '',
      MasterCode1: 1011,
    },
  ],
  lines: [
    ledgerLine(1, 1, 1004, -500),
    ledgerLine(1, 2, 1005, -45),
    ledgerLine(1, 3, 1012, -45),
    ledgerLine(1, 4, 1011, 590),
    {
      VchCode: 1,
      RecType: 2,
      SrNo: 1,
      MasterCode1: 4002,
      Value1: 5,
      Value3: 500,
      D2: 100,
      CM2: 2002,
    },
  ],
  otherInfo: [{ VchCode: 1, PurchaseBillNo: 'MS-77' }],
};

const company = { companyName: 'Demo Hardware', years: [year2024, year2023] };

test('convertBusy maps Busy masters onto the Tally import shapes', (t) => {
  const { masters: out, toDate } = convertBusy(company);
  t.equal(out.source, 'Busy');
  t.equal(out.companyName, 'Demo Hardware');
  t.equal(out.booksFrom, '2023-04-01', 'books start with the earliest year');
  t.equal(toDate, '2025-03-31', 'balances compare at the latest year end');
  t.deepEqual(out.groups, [
    { name: 'Branch Debtors', parent: 'Sundry Debtors' },
  ]);

  const ledger = (name: string) => out.ledgers.find((l) => l.name === name)!;
  t.equal(ledger('Cash').parent, 'Cash-in-Hand');
  t.equal(ledger('Office Rent Paid').parent, 'Indirect Expenses');
  t.equal(ledger('Cash').openingBalance, '-5000.00', 'debit stays negative');
  t.equal(ledger('Cash').closingBalance, '-3700.00');
  t.equal(ledger('Union Bank').closingBalance, '-2180.00');
  t.equal(ledger('Profit & Loss A/c').parent, '', 'P&L ledger goes to equity');
  t.notOk(ledger('Profit & Loss'), 'Busy P&L name is replaced');
  t.equal(ledger('Asha Traders').parent, 'Branch Debtors');
  t.equal(ledger('Asha Traders').gstin, '08ABCDE1234F1Z5');
  t.equal(ledger('Asha Traders').state, 'Rajasthan');
  t.deepEqual(ledger('Asha Traders').address, ['12 Market Road']);
  t.equal(ledger('Asha Traders').phone, '9000000000');
  t.equal(ledger('Asha Traders').incomeTaxNumber, 'ABCDE1234F');

  t.equal(
    out.ledgers.filter((l) => l.name === 'SGST').length,
    1,
    'split GST ledgers become one Ledra tax account'
  );
  t.equal(ledger('SGST').closingBalance, '45.00', 'their balances add up');
  t.equal(ledger('SGST').parent, 'Duties & Taxes');
  t.notOk(ledger('SGST Input @9%'));
  t.ok(ledger('CGST Output (RCM)'), 'reverse-charge ledgers stay separate');
  t.ok(
    out.warnings?.includes(
      'Busy GST ledgers "SGST", "SGST Input @9%" were imported into Ledra\'s SGST account'
    )
  );

  t.deepEqual(out.units, [
    { name: 'Pcs.', decimalPlaces: 0 },
    { name: 'Kgs.', decimalPlaces: 3 },
  ]);
  t.deepEqual(out.stockGroups, [
    { name: 'Hardware', parent: '' },
    { name: 'Bolts', parent: 'Hardware' },
  ]);
  t.deepEqual(out.stockItems[0], {
    name: 'Steel Bolt',
    parent: 'Bolts',
    unit: 'Pcs.',
    openingQuantity: '10 Pcs.',
    openingValue: '-500.00',
    hsnCode: '7318',
  });

  t.ok(
    out.warnings?.some((w) => /opened 2024.*Union Bank/.test(w)),
    'carry-forward differences are reported'
  );
  t.notOk(
    out.warnings?.some((w) => /Profit & Loss|Cash\b/.test(w)),
    'P&L and matching balances are not reported'
  );
  t.ok(out.warnings?.some((w) => /^1 Busy voucher/.test(w)));
  t.end();
});

test('convertBusy turns Busy vouchers into balanced voucher lines', (t) => {
  const { vouchers } = convertBusy(company);
  t.deepEqual(
    vouchers.map((v) => v.baseType),
    ['Sales', 'Receipt', 'Payment', 'Contra', 'Purchase'],
    'unknown type 15 is classified from its cash and bank lines'
  );
  for (const voucher of vouchers) {
    const sum = voucher.ledgerEntries.reduce((s, e) => s + Number(e.amount), 0);
    t.equal(Math.abs(sum) < 0.005, true, `${voucher.guid} balances`);
  }

  const [sale, receipt, payment, , purchase] = vouchers;
  t.equal(sale.number, '1/23');
  t.equal(sale.guid, 'busy:2023-04-01:1');
  t.equal(sale.date, '2023-05-10');
  t.equal(sale.partyLedgerName, 'Asha Traders');
  t.equal(sale.narration, 'Bolts sold');
  t.equal(sale.ledgerEntries.length, 4, 'bill sundry lines are not doubled');
  t.deepEqual(sale.ledgerEntries[0], {
    ledgerName: 'Asha Traders',
    amount: '-1180.00',
    isDeemedPositive: true,
    billAllocations: [],
  });
  t.deepEqual(sale.inventoryEntries[0], {
    stockItemName: 'Steel Bolt',
    amount: '1000.00',
    rate: '100.00',
    rateUnit: '',
    quantity: '10',
    unit: 'Pcs.',
    actualQuantity: '10',
    billedQuantity: '10',
    discount: '0',
    accountingAllocations: [{ ledgerName: 'Sales', amount: '1000.00' }],
  });
  t.equal(receipt.partyLedgerName, '', 'payments find their party by line');
  t.equal(payment.narration, 'June rent');
  t.equal(purchase.reference, 'MS-77');
  t.equal(purchase.inventoryEntries[0].amount, '-500.00');
  t.equal(purchase.inventoryEntries[0].quantity, '5');
  t.end();
});

test('convertBusy refuses data it cannot place', (t) => {
  t.throws(
    () => convertBusy({ years: [year2023, { ...year2023, file: 'copy.bds' }] }),
    /same financial year/
  );
  t.throws(() => convertBusy({ years: [] }), /No Busy financial year/);
  t.throws(
    () =>
      convertBusy({
        years: [{ ...year2023, lines: [ledgerLine(1, 1, 7777, -1)] }],
      }),
    /unknown ledger 7777/
  );
  t.end();
});

let manager: DatabaseManager;
class TestDatabaseManager extends DatabaseManager {
  constructor() {
    super();
    manager = this;
  }
}
const fyo = new Fyo({
  DatabaseDemux: TestDatabaseManager,
  isTest: true,
  isElectron: false,
});
setupTestFyo(fyo, __filename);

test('Busy data imports and reconciles through the shared importer', async (t) => {
  const { masters: out, vouchers, toDate } = convertBusy(company);
  const options = { toDate, user: 'busy-import@example.com', preview: false };
  const result = await runTallyImport(manager.db!, out, vouchers, options);

  t.equal(result.vouchers.created, 5);
  t.ok(result.reconciliation.ok, 'every closing balance matches Busy');
  t.ok(
    result.vouchers.documents.some(
      (d) => d.doctype === 'SalesInvoice' && !d.reason
    ),
    'the GST sale becomes a sales invoice'
  );
  t.ok(
    await fyo.db.exists('Party', 'Asha Traders'),
    'debtors under a custom group become customers'
  );
  t.equal(
    await fyo.getValue('Item', 'Steel Bolt', 'hsnCode'),
    '7318',
    'items keep their HSN code'
  );

  const again = await runTallyImport(manager.db!, out, vouchers, options);
  t.equal(again.vouchers.created, 0, 'a second run adds nothing');
  t.equal(again.vouchers.skippedExisting, 5);
});

closeTestFyo(fyo, __filename);
