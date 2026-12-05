import { DatabaseManager } from 'backend/database/manager';
import { Fyo } from 'fyo';
import test from 'tape';
import { closeTestFyo, setupTestFyo } from 'tests/helpers';
import { runTallyImport } from '../../tally/runTallyImport';
import { convertBusy } from '../convert';
import { company, ledgerLine, year2023 } from './busyFixture';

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
  t.deepEqual(ledger('Asha Traders').address, ['12 Market Road', 'गांधी चौक']);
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
