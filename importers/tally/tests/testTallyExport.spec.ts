import { DatabaseManager } from 'backend/database/manager';
import { Fyo } from 'fyo';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { Payment } from 'models/baseModels/Payment/Payment';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  buildTallyMastersXml,
  buildTallyVouchersXml,
  getTallyExportData,
  TallyExportData,
} from '../exportTally';
import { parseTallyMasters } from '../masters';
import { runTallyImport } from '../runTallyImport';
import { parseTallyVouchers } from '../vouchers';
import { parseXml, XmlNode } from '../xml';
import { value } from '../masters';

/**
 * Books exported for a CA's Tally must say exactly what Ledra's ledger says.
 * Checked two ways: the XML against Ledra's own balances, and a round trip
 * through Ledra's Tally importer into a fresh company, whose reconciliation
 * must come out clean.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const period = { fromDate: '2024-04-01', toDate: '2025-03-31' };
const customer = 'Anders & Sons';
const supplier = 'Wholesale <Supply>';
const item = 'Export Item';
let data: TallyExportData;
let mastersXml = '';
let vouchersXml = '';
const names = {
  old: '',
  sale: '',
  ret: '',
  receipt: '',
  purchase: '',
  cancelled: '',
};

function findAll(node: XmlNode, name: string): XmlNode[] {
  return [
    ...(node.name === name ? [node] : []),
    ...node.children.flatMap((c) => findAll(c, name)),
  ];
}

async function journal(
  date: string,
  debit: string,
  credit: string,
  amount: number
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date,
    userRemark: `Moved ${amount}`,
    accounts: [
      { account: debit, debit: fyo.pesa(amount), credit: fyo.pesa(0) },
      { account: credit, debit: fyo.pesa(0), credit: fyo.pesa(amount) },
    ],
  });
  await doc.sync();
  await doc.submit();
}

async function invoice(
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  party: string,
  date: string
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    party,
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
    date: new Date(date),
    items: [{ item, rate: fyo.pesa(1000), quantity: 2, tax: 'GST-18' }],
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

test('make books with openings, invoices, a return, payments and a cancelled bill', async (t) => {
  await fyo.singles.AccountingSettings!.setAndSync(
    'enablePartialPayment',
    true
  );
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: item, rate: 1000, unit: 'Unit' })
    .sync();
  const address = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    addressLine1: '14 Market Road',
    city: 'Mumbai',
    state: 'Maharashtra',
    postalCode: '400001',
    country: 'India',
  });
  await address.sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: customer,
      role: 'Customer',
      gstin: '27AAPFU0939F1ZV',
      gstType: 'Registered Regular',
      email: 'office@example.com',
      address: address.name,
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: supplier, role: 'Supplier' })
    .sync();

  // Before the period: capital in, and income that must close to P&L.
  await journal('2023-06-15', 'Cash', 'Shareholders Funds', 5000);
  await journal('2023-07-01', 'Cash', 'Service', 300);
  const old = await invoice(ModelNameEnum.SalesInvoice, customer, '2024-02-10');

  // In the period.
  await journal('2024-04-05', 'Cash', 'Secured Loans', 10000);
  const sale = await invoice(
    ModelNameEnum.SalesInvoice,
    customer,
    '2024-05-01'
  );
  const payment = sale.getPayment() as Payment;
  await payment.set('date', new Date('2024-05-20'));
  await payment.set('paymentMethod', 'Cash');
  await payment.set('amount', fyo.pesa(1000));
  payment.for![0].amount = fyo.pesa(1000);
  await payment.sync();
  await payment.submit();

  const ret = (await sale.getReturnDoc()) as Invoice;
  ret.date = new Date('2024-06-01');
  ret.items![0].quantity = -1;
  await ret.sync();
  await ret.submit();

  const purchase = await invoice(
    ModelNameEnum.PurchaseInvoice,
    supplier,
    '2024-07-01'
  );
  const cancelled = await invoice(
    ModelNameEnum.SalesInvoice,
    customer,
    '2024-08-01'
  );
  await cancelled.cancel();

  Object.assign(names, {
    old: old.name!,
    sale: sale.name!,
    ret: ret.name!,
    receipt: payment.name!,
    purchase: purchase.name!,
    cancelled: cancelled.name!,
  });
  t.ok(old.name && sale.name && ret.name, 'books made');
});

test('build the export', async (t) => {
  data = await getTallyExportData(fyo, period);
  mastersXml = buildTallyMastersXml(data);
  vouchersXml = buildTallyVouchersXml(data);
  t.ok(mastersXml.includes('<REPORTNAME>All Masters</REPORTNAME>'));
  t.ok(vouchersXml.includes('<REPORTNAME>Vouchers</REPORTNAME>'));
  t.deepEqual(data.warnings, [], 'no warnings');
});

test('masters: groups, party ledgers and names Tally will accept', (t) => {
  const masters = parseTallyMasters(parseXml(mastersXml));
  const ledger = (name: string) => masters.ledgers.find((l) => l.name === name);

  const reserved = [
    'Current Assets',
    'Sundry Debtors',
    'Capital Account',
    'Duties & Taxes',
  ];
  t.notOk(
    masters.groups.some((g) => reserved.includes(g.name)),
    'Tally’s own groups are used, not recreated'
  );
  t.equal(ledger('Debtors'), undefined, 'no Debtors control ledger');
  t.equal(ledger(customer)?.parent, 'Sundry Debtors', 'customer ledger');
  t.equal(ledger(supplier)?.parent, 'Sundry Creditors', 'supplier ledger');
  t.equal(ledger(customer)?.gstin, '27AAPFU0939F1ZV', 'GSTIN carried');
  t.equal(ledger(customer)?.state, 'Maharashtra', 'state carried');
  t.equal(ledger(customer)?.pincode, '400001', 'PIN carried');
  t.equal(ledger('Cash')?.parent, 'Cash-in-Hand', 'cash ledger');
  t.equal(ledger('Sales')?.parent, 'Sales Accounts', 'sales ledger');
  t.equal(
    ledger('Secured Loans A/c')?.parent,
    'Loans (Liability)',
    'a ledger named like a Tally group is renamed'
  );
  t.equal(
    masters.groups.find((g) => g.name === 'Stock Expenses')?.parent,
    'Direct Expenses',
    'own sub-groups sit under the matching Tally group'
  );

  t.equal(ledger('Cash')?.openingBalance, '-5300.00', 'cash opening is Dr');
  t.equal(
    ledger('Profit & Loss A/c')?.openingBalance,
    '2300.00',
    'income before the period (300 + the February sale) opens in P&L A/c'
  );
  t.equal(ledger('Service')?.openingBalance, '0.00', 'income opens at zero');
  t.equal(
    ledger(customer)?.openingBalance,
    '-2360.00',
    'customer opens with the unpaid February bill'
  );
  const openingTotal = masters.ledgers.reduce(
    (sum, l) => sum.add(fyo.pesa(l.openingBalance)),
    fyo.pesa(0)
  );
  t.ok(openingTotal.isZero(), 'opening balances add up to zero');
  t.end();
});

test('vouchers: types, signs, bills, and nothing cancelled', (t) => {
  const vouchers = parseTallyVouchers(parseXml(vouchersXml));
  const voucher = (number: string) =>
    vouchers.find((v) => v.number === number)!;

  t.equal(voucher(names.sale).type, 'Sales');
  t.equal(voucher(names.ret).type, 'Credit Note');
  t.equal(voucher(names.receipt).type, 'Receipt');
  t.equal(voucher(names.purchase).type, 'Purchase');
  t.equal(
    vouchers.filter((v) => v.type === 'Journal').length,
    1,
    'one journal in the period'
  );
  t.notOk(
    vouchers.some((v) => v.number === names.cancelled),
    'cancelled bill left out'
  );
  t.equal(vouchers.length, 5, 'five vouchers in the period');

  for (const v of vouchers) {
    const total = v.ledgerEntries.reduce(
      (sum, line) => sum.add(fyo.pesa(line.amount)),
      fyo.pesa(0)
    );
    t.ok(total.isZero(), `${v.number} balances`);
    t.ok(
      v.ledgerEntries.every(
        (line) => line.isDeemedPositive === line.amount.startsWith('-')
      ),
      `${v.number}: debits are negative and deemed positive`
    );
  }

  const sale = voucher(names.sale);
  t.equal(sale.partyLedgerName, customer);
  t.deepEqual(
    sale.ledgerEntries.find((l) => l.ledgerName === customer)?.billAllocations,
    [{ name: names.sale, billType: 'New Ref', amount: '-2360.00' }],
    'invoice opens a bill'
  );
  t.deepEqual(
    voucher(names.receipt).ledgerEntries.find((l) => l.ledgerName === customer)
      ?.billAllocations,
    [{ name: names.sale, billType: 'Agst Ref', amount: '1000.00' }],
    'receipt settles the bill'
  );
  t.deepEqual(
    voucher(names.ret).ledgerEntries.find((l) => l.ledgerName === customer)
      ?.billAllocations,
    [{ name: names.sale, billType: 'Agst Ref', amount: '1180.00' }],
    'credit note settles against the bill it returns'
  );
  t.end();
});

test('follows Tally’s documented import format', (t) => {
  // help.tallysolutions.com/sample-xml: accounting vouchers name their view.
  const vouchers = parseXml(vouchersXml);
  const voucherNodes = findAll(vouchers, 'VOUCHER');
  t.ok(voucherNodes.length > 0, 'vouchers found');
  t.ok(
    voucherNodes.every(
      (v) =>
        v.attrs.OBJVIEW === 'Accounting Voucher View' &&
        value(v, 'PERSISTEDVIEW') === 'Accounting Voucher View' &&
        value(v, 'ISINVOICE') === 'No'
    ),
    'every voucher is an accounting voucher, not an invoice'
  );

  const masters = parseXml(mastersXml);
  const ledgers = new Map(
    findAll(masters, 'LEDGER').map((node) => [node.attrs.NAME, node])
  );
  // Every new Tally company already has Cash and Profit & Loss A/c.
  t.equal(ledgers.get('Cash')?.attrs.ACTION, 'Alter', 'Cash is altered');
  t.equal(
    ledgers.get('Profit & Loss A/c')?.attrs.ACTION,
    'Alter',
    'Profit & Loss A/c is altered'
  );
  t.equal(ledgers.get('Sales')?.attrs.ACTION, 'Create', 'others are created');

  for (const [name, head] of [
    ['CGST', 'Central Tax'],
    ['SGST', 'State Tax'],
    ['IGST', 'Integrated Tax'],
  ]) {
    const ledger = ledgers.get(name);
    t.equal(value(ledger!, 'TAXTYPE'), 'GST', `${name} is a GST ledger`);
    t.equal(value(ledger!, 'GSTDUTYHEAD'), head, `${name} is ${head}`);
  }
  t.equal(value(ledgers.get('TDS')!, 'GSTDUTYHEAD'), '', 'TDS is not GST');

  // TallyPrime 3.0+ reads GST registration and address from dated lists.
  const party = ledgers.get(customer)!;
  const registration = party.children.find(
    (c) => c.name === 'LEDGSTREGDETAILS.LIST'
  )!;
  t.equal(value(registration, 'GSTIN'), '27AAPFU0939F1ZV', 'GSTIN, Prime 3+');
  t.equal(value(registration, 'GSTREGISTRATIONTYPE'), 'Regular');
  t.equal(value(registration, 'APPLICABLEFROM'), '20240401');
  const mailing = party.children.find(
    (c) => c.name === 'LEDMAILINGDETAILS.LIST'
  )!;
  t.equal(value(mailing, 'STATE'), 'Maharashtra', 'state, Prime 3+');
  t.equal(value(mailing, 'PINCODE'), '400001', 'PIN, Prime 3+');
  t.equal(value(party, 'PARTYGSTIN'), '27AAPFU0939F1ZV', 'GSTIN, older Tally');

  // Bill-wise opening: the unpaid February bill, so the period's receipts
  // and returns against older bills find it.
  const bills = party.children.filter((c) => c.name === 'BILLALLOCATIONS.LIST');
  t.deepEqual(
    bills.map((b) => [
      value(b, 'NAME'),
      value(b, 'BILLDATE'),
      value(b, 'OPENINGBALANCE'),
    ]),
    [[names.old, '20240210', '-2360.00']],
    'opening bill is the February invoice'
  );
  t.equal(
    value(party, 'OPENINGBALANCE'),
    '-2360.00',
    'opening bills add up to the opening balance'
  );
  t.end();
});

test('XML stays valid with characters Tally cannot read', (t) => {
  const xml = buildTallyMastersXml({
    ...data,
    groups: [],
    ledgers: [
      {
        name: 'Bad\u0001Name & Co',
        parent: 'Sundry Debtors',
        openingBalance: '0.00',
        closingBalance: '0.00',
        isParty: true,
      },
    ],
  });
  t.notOk(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(xml),
    'no control characters'
  );
  t.ok(xml.includes('NAME="BadName &amp; Co"'), 'escaped');
  t.end();
});

test('reads TallyPrime 3.0+ ledgers that keep the address in mailing details', (t) => {
  const xml = `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA><TALLYMESSAGE>
    <LEDGER NAME="Prime Party" ACTION="Create">
      <PARENT>Sundry Debtors</PARENT>
      <LEDMAILINGDETAILS.LIST>
        <ADDRESS.LIST TYPE="String"><ADDRESS>Old Road</ADDRESS></ADDRESS.LIST>
        <APPLICABLEFROM>20170701</APPLICABLEFROM>
        <STATE>Gujarat</STATE><PINCODE>380001</PINCODE>
      </LEDMAILINGDETAILS.LIST>
      <LEDMAILINGDETAILS.LIST>
        <ADDRESS.LIST TYPE="String"><ADDRESS>New Road</ADDRESS></ADDRESS.LIST>
        <APPLICABLEFROM>20240401</APPLICABLEFROM>
        <STATE>Gujarat</STATE><PINCODE>380001</PINCODE>
      </LEDMAILINGDETAILS.LIST>
      <LEDGSTREGDETAILS.LIST>
        <APPLICABLEFROM>20170701</APPLICABLEFROM>
        <GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE>
        <GSTIN>24AAACC1206D1ZM</GSTIN>
      </LEDGSTREGDETAILS.LIST>
      <OPENINGBALANCE>-500.00</OPENINGBALANCE>
    </LEDGER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
  const masters = parseTallyMasters(parseXml(xml));
  const ledger = masters.ledgers[0];
  t.equal(ledger.state, 'Gujarat');
  t.equal(ledger.pincode, '380001');
  t.equal(ledger.gstin, '24AAACC1206D1ZM');
  t.deepEqual(ledger.address, ['New Road'], 'latest address');
  t.deepEqual(masters.warnings ?? [], [], 'no unsupported-field warnings');
  t.end();
});

test('closing balances match Ledra’s ledger', async (t) => {
  const masters = parseTallyMasters(parseXml(mastersXml));
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['debit', 'credit'],
    filters: {
      reverted: false,
      party: customer,
      account: 'Debtors',
      date: ['<=', period.toDate],
    },
  })) as { debit: string; credit: string }[];
  const owed = rows.reduce(
    (sum, r) => sum.add(fyo.pesa(r.debit)).sub(fyo.pesa(r.credit)),
    fyo.pesa(0)
  );
  t.equal(
    owed.round(2),
    '2540.00',
    'Ledra: customer owes 2360 + 2360 - 1000 - 1180'
  );
  t.equal(
    masters.ledgers.find((l) => l.name === customer)?.closingBalance,
    owed.neg().round(2),
    'Tally closing is the same, as a debit'
  );
  t.end();
});

test('round trip: Ledra’s Tally importer takes the files and reconciles', async (t) => {
  let manager: DatabaseManager | undefined;
  class TargetManager extends DatabaseManager {
    constructor() {
      super();
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      manager = this;
    }
  }
  const target = new Fyo({
    DatabaseDemux: TargetManager,
    isTest: true,
    isElectron: false,
  });
  const { default: setupInstance } = await import('src/setup/setupInstance');
  const { getTestSetupWizardOptions } = await import('tests/helpers');
  await setupInstance(':memory:', getTestSetupWizardOptions(), target);

  const masters = parseTallyMasters(parseXml(mastersXml));
  // In Tally the CA creates the company with books from this date.
  masters.booksFrom = period.fromDate;
  const vouchers = parseTallyVouchers(parseXml(vouchersXml));
  const result = await runTallyImport(manager!.db!, masters, vouchers, {
    toDate: period.toDate,
    preview: true,
    user: 'export-test@example.com',
  });

  t.equal(result.vouchers.created, vouchers.length, 'every voucher imports');
  t.equal(result.reconciliation.ok, true, 'balances reconcile');
  await target.close();
});

closeTestFyo(fyo, __filename);
