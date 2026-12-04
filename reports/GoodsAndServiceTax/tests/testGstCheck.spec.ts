import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { GstCheck } from '../GstCheck';
import {
  getGstinCheckChar,
  getGstinProblem,
  getGstIssues,
  getHsnProblem,
} from '../gstIssues';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const companyGstin = '29AAAAA0000A1ZY'; // Karnataka, valid check digit
const buyerGstin = '29BBBBB0000B1ZP'; // Karnataka, valid check digit

test('GSTIN check digit and format', (t) => {
  t.equal(getGstinCheckChar('27AAPFU0939F1Z'), 'V', 'published sample');
  t.equal(getGstinCheckChar('27AAACR5055K1Z'), '7', 'second sample');
  t.equal(getGstinProblem('27AAPFU0939F1ZV'), null, 'valid GSTIN passes');
  t.equal(getGstinProblem('27aapfu0939f1zv'), null, 'lower case is fine');
  t.match(
    getGstinProblem('27AAPFU0939F1ZX') ?? '',
    /check digit/,
    'typo caught by the check digit'
  );
  t.match(getGstinProblem('27AAPFU0939') ?? '', /15 characters/, 'too short');
  t.match(
    getGstinProblem('45AAPFU0939F1ZV') ?? '',
    /not a GST state code/,
    'unknown state code'
  );
  t.end();
});

test('HSN/SAC codes', (t) => {
  t.equal(getHsnProblem('8471'), null, '4 digits');
  t.equal(getHsnProblem('998314'), null, '6 digits');
  t.equal(getHsnProblem('84713010'), null, '8 digits');
  t.match(getHsnProblem('') ?? '', /no HSN/, 'missing');
  t.match(getHsnProblem('847') ?? '', /4, 6 or 8/, 'odd length');
  t.match(getHsnProblem('84A1') ?? '', /digits only/, 'not digits');
  t.end();
});

async function party(name: string, values: DocValueMap = {}) {
  await fyo.doc.getNewDoc(ModelNameEnum.Party, { name, ...values }).sync();
}

async function invoice(
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  partyName: string,
  items: { item: string; quantity: number; rate: number; tax?: string }[],
  values: DocValueMap = {}
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    party: partyName,
    date: '2026-05-10',
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
    items,
    ...values,
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

test('GST Check lists each problem against the voucher to fix', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('gstin', companyGstin);
  await settings.sync();

  for (const [name, tax, hsnCode] of [
    ['Good item', 'GST-18', '84713010'],
    ['IGST item', 'IGST-18', '8471'],
    ['No HSN item', 'GST-18', ''],
    ['Untaxed item', undefined, '1006'],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, {
        name,
        rate: 100,
        tax,
        hsnCode,
        for: 'Both',
      })
      .sync();
  }

  const karnataka = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Mysuru address',
    addressLine1: 'Sayyaji Rao Road',
    city: 'Mysuru',
    state: 'Karnataka',
    country: 'India',
  });
  await karnataka.sync();

  await party('Good buyer', {
    gstin: buyerGstin,
    gstType: 'Registered Regular',
  });
  await party('Typo buyer', {
    gstin: '29BBBBB0000B1ZQ',
    gstType: 'Registered Regular',
  });
  await party('Local consumer', { address: karnataka.name });
  await party('Walk-in', {});
  await party('Unregistered supplier', {});

  const clean = await invoice(ModelNameEnum.SalesInvoice, 'Good buyer', [
    { item: 'Good item', quantity: 1, rate: 100 },
  ]);
  const typo = await invoice(ModelNameEnum.SalesInvoice, 'Typo buyer', [
    { item: 'Good item', quantity: 1, rate: 100 },
  ]);
  await invoice(ModelNameEnum.SalesInvoice, 'Typo buyer', [
    { item: 'Good item', quantity: 2, rate: 100 },
  ]);
  const wrongHead = await invoice(
    ModelNameEnum.SalesInvoice,
    'Local consumer',
    // Tax typed on the line (as an import would) is kept as given.
    [{ item: 'IGST item', quantity: 1, rate: 100, tax: 'IGST-18' }]
  );
  const noHsn = await invoice(ModelNameEnum.SalesInvoice, 'Local consumer', [
    { item: 'No HSN item', quantity: 1, rate: 100 },
  ]);
  const walkIn = await invoice(ModelNameEnum.SalesInvoice, 'Walk-in', [
    { item: 'Untaxed item', quantity: 1, rate: 100 },
  ]);
  const purchase = await invoice(
    ModelNameEnum.PurchaseInvoice,
    'Unregistered supplier',
    [{ item: 'Good item', quantity: 1, rate: 100 }]
  );
  // Outside the period: never reported
  await invoice(
    ModelNameEnum.SalesInvoice,
    'Local consumer',
    [{ item: 'IGST item', quantity: 1, rate: 100 }],
    { date: '2026-06-02' }
  );

  const issues = await getGstIssues(fyo, '2026-05-01', '2026-05-31');
  const about = (name: string | undefined) =>
    issues.filter((issue) => issue.name === name);

  t.deepEqual(about(clean.name), [], 'a correct B2B invoice has no problems');

  const partyIssues = about('Typo buyer');
  t.equal(partyIssues.length, 1, 'a bad GSTIN is reported once per party');
  t.equal(
    partyIssues[0]?.schemaName,
    ModelNameEnum.Party,
    'and opens the party'
  );
  t.equal(partyIssues[0]?.level, 'Error', 'as an error');
  t.deepEqual(about(typo.name), [], 'its invoices carry no extra rows');

  t.deepEqual(
    about(wrongHead.name).map((issue) => [issue.level, issue.problem]),
    [
      [
        'Error',
        'Supply within Karnataka is intra-state but IGST was charged instead of CGST/SGST',
      ],
    ],
    'IGST on an intra-state sale is an error'
  );
  t.equal(
    about(wrongHead.name)[0]?.schemaName,
    ModelNameEnum.SalesInvoice,
    'and opens the invoice'
  );

  t.deepEqual(
    about(noHsn.name).map((issue) => issue.problem),
    ['Item "No HSN item" has no HSN/SAC code'],
    'a missing HSN is reported against its invoice'
  );

  t.deepEqual(
    about(walkIn.name)
      .map((issue) => `${issue.level}: ${issue.problem}`)
      .sort(),
    [
      'Warning: Item "Untaxed item" has no GST tax template, so it is reported as nil rated',
      "Warning: No place of supply on the invoice or the customer's address, so your own state is assumed",
    ],
    'no tax template and no place of supply are warnings'
  );

  t.deepEqual(
    about(purchase.name).map((issue) => issue.problem),
    [
      "GST was charged by a supplier with no GSTIN, so this input tax credit can't be claimed",
    ],
    'tax from an unregistered supplier is flagged'
  );

  t.ok(
    issues.every((issue) => issue.date !== '2026-06-02'),
    'invoices outside the period are not checked'
  );
  const firstWarning = issues.findIndex((issue) => issue.level === 'Warning');
  t.ok(
    issues.slice(firstWarning).every((issue) => issue.level === 'Warning'),
    'errors come before warnings'
  );

  const report = new GstCheck(fyo);
  report.fromDate = '2026-05-01';
  report.toDate = '2026-05-31';
  await report.setReportData();
  t.equal(
    report.reportData.length,
    issues.length,
    'one report row per problem'
  );
  t.ok(
    report.reportData.every((row) => row.document?.name),
    'every row opens a document'
  );
});

test('GST Check: e-invoice address checks are opt-in', async (t) => {
  const plain = await getGstIssues(fyo, '2026-05-01', '2026-05-31');
  t.ok(
    plain.every((issue) => !issue.problem.startsWith('E-invoice')),
    'off by default'
  );

  const issues = await getGstIssues(fyo, '2026-05-01', '2026-05-31', {
    eInvoice: true,
  });
  const eInvoice = issues.filter((issue) =>
    issue.problem.startsWith('E-invoice')
  );
  const seller = eInvoice.filter((issue) => !issue.name);
  t.ok(seller.length > 0, 'the company address problems are reported');
  t.equal(
    new Set(seller.map((issue) => issue.problem)).size,
    seller.length,
    'each company address problem only once'
  );
  t.ok(
    seller.every((issue) => issue.problem.endsWith('in Print Settings.')),
    'saying where to fix them'
  );

  const buyer = eInvoice.filter((issue) => issue.name);
  t.ok(
    buyer.some(
      (issue) =>
        issue.party === 'Good buyer' &&
        issue.problem === 'E-invoice: Buyer address line 1 is missing' &&
        issue.schemaName === ModelNameEnum.SalesInvoice
    ),
    'a registered buyer with no address is reported on its invoice'
  );
  t.ok(
    buyer.every((issue) => !/GSTIN|Document number/.test(issue.problem)),
    'GSTIN and number problems are not repeated'
  );
  t.ok(
    buyer.every((issue) => issue.party !== 'Local consumer'),
    'unregistered buyers need no e-invoice'
  );
});

test('GST Check: wrong company GSTIN and a clean period', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('gstin', '29AAAAA0000A1Z5');
  await settings.sync();
  const issues = await getGstIssues(fyo, '2027-01-01', '2027-01-31');
  t.equal(issues.length, 1, 'only the company GSTIN problem');
  t.match(
    issues[0]?.problem ?? '',
    /company GSTIN .* check digit/,
    'explained'
  );

  await settings.set('gstin', companyGstin);
  await settings.sync();
  const report = new GstCheck(fyo);
  report.fromDate = '2027-01-01';
  report.toDate = '2027-01-31';
  await report.setReportData();
  t.equal(report.reportData.length, 1, 'a single row');
  t.equal(
    report.reportData[0].cells[4].value,
    'No GST problems found in this period.',
    'saying the period is clean'
  );
});

closeTestFyo(fyo, __filename);
