import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { Payment } from 'models/baseModels/Payment/Payment';
import { ModelNameEnum } from 'models/types';
import { PurchaseInvoice } from 'models/regionalModels/in/PurchaseInvoice';
import {
  getTdsDeductions,
  TdsDeductions,
} from 'reports/TdsDeductions/TdsDeductions';
import {
  getPendingTdsDeductions,
  TdsChallan,
} from 'models/regionalModels/in/TdsChallan';
import test from 'tape';
import formatData from '../form140Format.json';
import {
  buildForm140,
  getForm140FileName,
  getForm140Problems,
  getQuarterDates,
  splitAddress,
} from '../form140';
import { loadForm140 } from '../form140Data';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  computeTds,
  getFinancialYearStart,
  getPanFromGstin,
  getPayeeKind,
  getSectionLabel,
  getTdsSection,
  getTdsSections,
  isIndividualPan,
  isValidPan,
  isValidTan,
} from '..';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const section = (id: string) => getTdsSection(id, '2026-06-01')!;

test('TDS data and helpers', (t) => {
  const ids = getTdsSections().map((s) => s.id);
  t.equal(new Set(ids).size, ids.length, 'section ids are unique');
  for (const s of getTdsSections()) {
    t.ok(
      s.rates.individual > 0 && s.rates.other > 0 && s.noPanRate > 0,
      `${s.id} has rates`
    );
    t.ok(
      s.singleThreshold !== null || s.annualThreshold !== null,
      `${s.id} has a threshold`
    );
  }
  t.equal(getSectionLabel(section('contractor'), '2026-03-31'), '194C');
  t.equal(
    getSectionLabel(section('contractor'), '2026-04-01'),
    '393(1) Table Sl. 6(i)',
    'the 2025 Act label from 1 April 2026'
  );
  t.ok(isValidPan('ABCPK1234F'), 'valid PAN');
  t.notOk(isValidPan('ABCPK1234'), 'short PAN');
  t.equal(getPanFromGstin('29ABCPK1234F1Z5'), 'ABCPK1234F', 'PAN in GSTIN');
  t.equal(getPayeeKind('ABCPK1234F'), 'individual', 'P is an individual');
  t.equal(getPayeeKind('ABCHK1234F'), 'individual', 'H is a HUF');
  t.equal(getPayeeKind('ABCCK1234F'), 'other', 'C is a company');
  t.equal(getFinancialYearStart('2026-03-31'), '2025-04-01');
  t.equal(getFinancialYearStart('2026-04-01'), '2026-04-01');
  t.end();
});

test('computeTds thresholds and rates', (t) => {
  const contractor = section('contractor');
  const tds = (
    base: number,
    priorBase = 0,
    priorUntaxedBase = 0,
    pan = 'ABCPK1234F',
    s = contractor
  ) => computeTds({ section: s, base, pan, priorBase, priorUntaxedBase });

  t.deepEqual(tds(30000), { rate: 1, taxedBase: 0, amount: 0 }, 'at 30,000');
  t.deepEqual(
    tds(30001),
    { rate: 1, taxedBase: 30001, amount: 300 },
    'one bill over 30,000'
  );
  t.deepEqual(
    tds(20000, 80000, 80000),
    { rate: 1, taxedBase: 0, amount: 0 },
    'year total exactly 1,00,000'
  );
  t.deepEqual(
    tds(20000, 90000, 50000),
    { rate: 1, taxedBase: 70000, amount: 700 },
    'crossing 1,00,000 taxes this bill and the earlier untaxed ones'
  );
  t.equal(tds(40000, 0, 0, 'ABCCK1234F').amount, 800, 'company rate 2%');
  t.deepEqual(
    tds(40000, 0, 0, ''),
    { rate: 20, taxedBase: 40000, amount: 8000 },
    'no PAN: 20%'
  );
  t.equal(tds(0).amount, 0, 'nothing on zero');
  t.equal(tds(-5000).amount, 0, 'nothing on a negative value');
  t.equal(tds(30049.5).amount, 300, 'rounded to the rupee (300.495)');
  t.equal(tds(30050).amount, 301, 'rounded to the rupee (300.50)');

  const professional = section('professional');
  t.equal(
    tds(50000, 0, 0, 'ABCPK1234F', professional).amount,
    0,
    'professional fees at 50,000 for the year'
  );
  t.equal(
    tds(10000, 45000, 45000, 'ABCPK1234F', professional).amount,
    5500,
    'professional fees: whole 55,000 once over 50,000'
  );

  const goods = section('goods');
  t.deepEqual(
    tds(200000, 4900000, 4900000, 'ABCCK1234F', goods),
    { rate: 0.1, taxedBase: 100000, amount: 100 },
    'goods: only the part over 50 lakh'
  );
  t.equal(
    tds(100000, 6000000, 0, 'ABCCK1234F', goods).amount,
    100,
    'goods: whole bill once already over'
  );
  t.equal(
    tds(100000, 0, 0, '', goods).amount,
    0,
    'goods: nothing under 50 lakh even with no PAN'
  );
  t.equal(tds(5100000, 0, 0, '', goods).rate, 5, 'goods: 5% with no PAN');
  t.end();
});

async function bill(party: string, rate: number, values: DocValueMap = {}) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
    party,
    account: 'Creditors',
    date: '2026-06-10',
    items: [{ item: 'Labour', quantity: 1, rate }],
    ...values,
  }) as PurchaseInvoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

async function tdsLedger(name: string) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit', 'reverted', 'referenceName'],
    filters: { account: 'TDS' },
  });
  return rows
    .filter((row) => !row.reverted)
    .filter((row) => String(row.referenceName) === name)
    .map(
      (row) => fyo.pesa(row.credit as string).sub(row.debit as string).float
    );
}

test('purchase bills deduct TDS and settle it against the bill', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Labour',
      rate: 100,
      for: 'Purchases',
      itemType: 'Service',
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Kumar Contractor',
      role: 'Supplier',
      gstType: 'Registered Regular',
      gstin: '29ABCPK1234F1Z5',
      tdsSection: 'contractor',
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'No PAN Consultant',
      role: 'Supplier',
      tdsSection: 'professional',
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Plain Supplier',
      role: 'Supplier',
    })
    .sync();

  const party = await fyo.doc.getDoc(ModelNameEnum.Party, 'Kumar Contractor');
  t.equal(party.get('pan'), 'ABCPK1234F', 'PAN filled from the GSTIN');

  const first = await bill('Kumar Contractor', 20000);
  t.equal(first.tdsSection, 'contractor', 'section comes from the supplier');
  t.equal(first.tdsAmount?.float, 0, 'first bill under both thresholds');
  t.equal(first.outstandingAmount?.float, 20000, 'owed in full');

  const second = await bill('Kumar Contractor', 40000);
  t.equal(second.tdsAmount?.float, 400, 'bill over 30,000: 1%');
  t.equal(second.outstandingAmount?.float, 39600, 'supplier is owed the rest');
  t.deepEqual(
    await tdsLedger(await tdsPaymentOf(second)),
    [400],
    'TDS credited'
  );

  const third = await bill('Kumar Contractor', 50000);
  t.equal(
    third.tdsBase?.float,
    70000,
    'crossing 1,00,000 also taxes the untaxed first bill'
  );
  t.equal(third.tdsAmount?.float, 700, '1% of 70,000');
  t.equal(third.outstandingAmount?.float, 49300, 'owed less the TDS');

  const plain = await bill('Plain Supplier', 90000);
  t.equal(plain.tdsAmount?.float ?? 0, 0, 'no section, no TDS');
  t.equal(plain.outstandingAmount?.float, 90000, 'owed in full');

  const noPan = await bill('No PAN Consultant', 60000);
  t.equal(noPan.tdsRate, 20, 'no PAN: 20%');
  t.equal(noPan.tdsAmount?.float, 12000, '20% of 60,000');

  const creditors = await fyo.db.getAllRaw(
    ModelNameEnum.AccountingLedgerEntry,
    {
      fields: ['debit', 'credit', 'reverted'],
      filters: { account: 'Creditors', party: 'Kumar Contractor' },
    }
  );
  const owed = creditors
    .filter((row) => !row.reverted)
    .reduce(
      (sum, row) => sum.add(row.credit as string).sub(row.debit as string),
      fyo.pesa(0)
    );
  t.equal(owed.float, 108900, 'supplier ledger: 1,10,000 less 1,100 TDS');

  const paymentName = await tdsPaymentOf(second);
  await second.cancel();
  const payment = (await fyo.doc.getDoc(
    ModelNameEnum.Payment,
    paymentName
  )) as Payment;
  t.ok(payment.isCancelled, 'cancelling the bill cancels its TDS entry');
  t.deepEqual(await tdsLedger(paymentName), [], 'and reverses the TDS');

  const returnDoc = (await (
    third as Invoice
  ).getReturnDoc()) as PurchaseInvoice;
  await returnDoc.sync();
  await returnDoc.submit();
  t.equal(returnDoc.tdsAmount?.float ?? 0, 0, 'a debit note deducts no TDS');
});

async function tdsPaymentOf(doc: PurchaseInvoice) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.PaymentFor, {
    fields: ['parent'],
    filters: { referenceName: doc.name! },
  });
  for (const { parent } of rows) {
    const method = await fyo.getValue(
      ModelNameEnum.Payment,
      parent as string,
      'paymentMethod'
    );
    if (method === 'TDS') {
      return parent as string;
    }
  }
  return '';
}

test('TDS Deductions lists what the quarterly statement needs', async (t) => {
  const rows = await getTdsDeductions(fyo, '2026-04-01', '2026-06-30');
  t.deepEqual(
    rows.map((row) => [
      row.party,
      row.pan,
      row.section,
      row.paymentCode,
      row.billValue.float,
      row.taxedValue.float,
      row.rate,
      row.tds.float,
    ]),
    [
      [
        'Kumar Contractor',
        'ABCPK1234F',
        '393(1) Table Sl. 6(i)',
        '1023',
        50000,
        70000,
        1,
        700,
      ],
      [
        'No PAN Consultant',
        '',
        '393(1) Table Sl. 6(iii).D(b)',
        '1027',
        60000,
        60000,
        20,
        12000,
      ],
    ],
    'posted deductions only, with section and code by date and payee'
  );
  t.equal(
    (await getTdsDeductions(fyo, '2026-04-01', '2026-06-30', 'professional'))
      .length,
    1,
    'filtered by section'
  );

  const report = new TdsDeductions(fyo);
  report.fromDate = '2026-04-01';
  report.toDate = '2026-06-30';
  await report.setReportData();
  t.equal(report.reportData.length, 3, 'a row per deduction and a total');
  t.equal(report.reportData[2].cells[9].rawValue, 12700, 'total TDS');
  t.equal(
    report.reportData[0].document?.name,
    rows[0].bill,
    'rows open the bill'
  );
});

test('TDS challan pays pending deductions', async (t) => {
  const pending = await getPendingTdsDeductions(fyo, '2026-06-30');
  t.deepEqual(
    pending.map((row) => [row.party, row.tds.float]),
    [
      ['Kumar Contractor', 700],
      ['No PAN Consultant', 12000],
    ],
    'live bills with TDS are pending'
  );

  const challan = fyo.doc.getNewDoc(ModelNameEnum.TdsChallan, {
    date: '2026-07-05',
    depositAccount: 'Cash',
    bsrCode: '0510001',
    challanNumber: '00042',
  }) as TdsChallan;
  await challan.set('deductedUpTo', '2026-06-30');
  t.equal(challan.deductions?.length, 2, 'deductions filled up to the date');
  t.equal(challan.tdsAmount?.float, 12700, 'TDS total');

  await challan.set('interest', fyo.pesa(150));
  await rejects(
    t,
    challan.sync(),
    /interest and fee/,
    'interest needs an account'
  );
  await challan.set('interestAccount', 'Miscellaneous Expenses');
  t.equal(challan.total?.float, 12850, 'total with interest');
  await challan.sync();
  await challan.submit();

  const entries = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit'],
    filters: { referenceName: challan.name!, reverted: false },
  });
  const net = (account: string) =>
    entries
      .filter((row) => row.account === account)
      .reduce(
        (sum, row) => sum.add(row.debit as string).sub(row.credit as string),
        fyo.pesa(0)
      ).float;
  t.equal(net('TDS'), 12700, 'TDS payable cleared');
  t.equal(net('Miscellaneous Expenses'), 150, 'interest expensed');
  t.equal(net('Cash'), -12850, 'paid from cash');

  t.deepEqual(
    await getPendingTdsDeductions(fyo, '2026-06-30'),
    [],
    'nothing pending once paid'
  );
  const rows = await getTdsDeductions(fyo, '2026-04-01', '2026-06-30');
  t.ok(
    rows.every(
      (row) =>
        row.challan?.bsrCode === '0510001' &&
        row.challan.challanNumber === '00042' &&
        row.challan.date === '2026-07-05'
    ),
    'deductions show their challan'
  );

  const again = fyo.doc.getNewDoc(ModelNameEnum.TdsChallan, {
    date: '2026-07-06',
    deductedUpTo: '2026-06-30',
    depositAccount: 'Cash',
    deductions: [
      { bill: rows[0].bill, party: rows[0].party, tds: rows[0].tds },
    ],
  });
  await rejects(t, again.sync(), /already paid/, 'a bill is paid only once');

  await rejects(
    t,
    fyo.doc.getNewDoc(ModelNameEnum.TdsChallan).set('bsrCode', '123'),
    /7 digits/,
    'BSR code is checked'
  );

  await challan.cancel();
  t.equal(
    (await getPendingTdsDeductions(fyo, '2026-06-30')).length,
    2,
    'cancelling the challan makes them pending again'
  );
});

test('Form 140 helpers', (t) => {
  t.deepEqual(getQuarterDates(2026, 1), {
    from: '2026-04-01',
    to: '2026-06-30',
  });
  t.deepEqual(getQuarterDates(2026, 3), {
    from: '2026-10-01',
    to: '2026-12-31',
  });
  t.deepEqual(getQuarterDates(2026, 4), {
    from: '2027-01-01',
    to: '2027-03-31',
  });
  t.deepEqual(
    splitAddress([
      'No. 12, 3rd Cross, Very Long Industrial Area Road',
      'Peenya 2nd Stage',
    ]),
    [
      'No. 12, 3rd Cross, Very',
      'Long Industrial Area Road',
      'Peenya 2nd Stage',
      '',
    ],
    'address split into 25-character slots at spaces'
  );
  t.end();
});

test('Form 140 file from the books', async (t) => {
  const challan = fyo.doc.getNewDoc(ModelNameEnum.TdsChallan, {
    date: '2026-07-07',
    depositAccount: 'Cash',
    bsrCode: '0510001',
    challanNumber: '00043',
  }) as TdsChallan;
  await challan.set('deductedUpTo', '2026-06-30');
  await challan.sync();
  await challan.submit();

  const before = await loadForm140(fyo, {
    taxYear: 2026,
    quarter: 1,
    created: '2026-07-20',
  });
  const messages = getForm140Problems(before.statement).map((p) => p.message);
  t.ok(
    messages.some((m) => m.startsWith('TAN')),
    'TAN is asked for'
  );
  t.ok(
    messages.some((m) => m.includes('deductor type')),
    'deductor type is asked for'
  );

  const address = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Head office',
    addressLine1: '12, 3rd Cross, Peenya Industrial Area',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560058',
    country: 'India',
  });
  await address.sync();
  const print = await fyo.doc.getDoc(ModelNameEnum.PrintSettings);
  await print.setAndSync({
    companyName: 'Acme Works',
    address: address.name,
    email: 'accounts@acme.example',
    phone: '+91 98450 12345',
  });
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({
    gstin: '29AAACA1234A1Z5',
    tan: 'blra12345e',
    deductorType: 'K',
    responsiblePerson: 'Asha Rao',
    responsibleDesignation: 'Director',
    responsiblePan: 'ABCPR1234K',
  });

  const { statement, problems } = await loadForm140(fyo, {
    taxYear: 2026,
    quarter: 1,
    created: '2026-07-20',
  });
  t.deepEqual(problems, [], 'every deduction is in a challan');
  t.deepEqual(getForm140Problems(statement), [], 'nothing for FVU to reject');
  t.equal(statement.deductor.pan, 'AAACA1234A', 'company PAN from the GSTIN');
  t.equal(statement.challans.length, 1);
  t.equal(statement.challans[0].tax, 12700);

  const file = buildForm140(statement);
  t.ok(file.endsWith('\r\n'), 'last line ends with CRLF');
  const rows = file
    .trimEnd()
    .split('\r\n')
    .map((line) => line.split('^'));
  t.deepEqual(
    rows.map((row) => row[1]),
    ['FH', 'BH', 'CD', 'DD', 'DD'],
    'one batch, one challan, two deductees'
  );
  t.deepEqual(
    rows.map((row) => row[0]),
    ['1', '2', '3', '4', '5'],
    'line numbers run through the file'
  );
  for (const row of rows) {
    const type = row[1] as keyof typeof formatData.fieldCounts;
    t.equal(
      row.length,
      formatData.fieldCounts[type],
      `${type} has every field`
    );
  }
  const [fh, bh, cd, dd1, dd2] = rows;
  t.deepEqual(fh.slice(2, 10), [
    'NS1',
    'R',
    '20072026',
    '1',
    'D',
    'BLRA12345E',
    '1',
    'Ledra',
  ]);
  t.equal(bh[4], '140', 'form number');
  t.equal(bh[15], '202728', 'assessment year');
  t.equal(bh[16], '202627', 'tax year');
  t.equal(bh[17], 'Q1');
  t.equal(bh[25], '15', 'Karnataka is 15 in the TDS state list');
  t.equal(bh[29], '9845012345', 'phone without +91');
  t.equal(bh[31], 'K');
  t.equal(bh[46], '12700.00', 'batch deposit total');
  t.equal(bh[51], 'N', 'no earlier statement');
  t.equal(bh[58], 'ABCPR1234K');
  t.deepEqual(
    [cd[5], cd[7], cd[11], cd[12], cd[14], cd[16], cd[18], cd[20], cd[22]],
    [
      'N',
      '12700.00',
      '12700.00',
      'C',
      '0510001',
      '43',
      '07072026',
      '12700.00',
      '200',
    ],
    'challan record'
  );
  const kumar = [dd1, dd2].find((row) => row[8] === 'Kumar Contractor')!;
  const noPan = [dd1, dd2].find((row) => row[8] === 'No PAN Consultant')!;
  t.equal(kumar[7], 'ABCPK1234F');
  t.equal(kumar[14], '1023', 'contractor, individual');
  t.equal(kumar[27], '1.0000', 'rate with 4 decimals');
  t.equal(noPan[7], 'PANNOTAVBL');
  t.equal(noPan[14], '1027', 'professional fees');
  t.equal(noPan[31], 'C', 'higher rate for no PAN is flagged');
  t.equal(getForm140FileName(statement), 'BLRA12345E_140_Q1_2026-27.txt');

  const filed = getForm140Problems({ ...statement, previousToken: '123' });
  t.ok(
    filed.some((p) => p.message.includes('15 digits')),
    'token checked'
  );
  await challan.cancel();
});

async function rejects(
  t: test.Test,
  promise: Promise<unknown>,
  pattern: RegExp,
  message: string
) {
  try {
    await promise;
    t.fail(message);
  } catch (error) {
    t.match(String((error as Error).message), pattern, message);
  }
}

closeTestFyo(fyo, __filename);

test('TAN check letter and PAN holder type, as the FVU tests them', (t) => {
  // T-FV-1010: 12345 mod 7 = 4, so the last letter is E or L.
  t.ok(isValidTan('MUMA12345E'));
  t.ok(isValidTan('muma12345l'));
  t.notOk(isValidTan('MUMA12345A'), 'wrong check letter');
  t.notOk(isValidTan('MUM12345E'), 'wrong shape');
  // T-FV-2030: the fourth letter is the holder type.
  t.ok(isValidPan('ABCPE1234F'));
  t.notOk(isValidPan('ABCDE1234F'), 'D is no holder type');
  // T-FV-2235: the person responsible files with their own PAN.
  t.ok(isIndividualPan('ABCPE1234F'));
  t.notOk(isIndividualPan('AAACA1234A'), 'company PAN');
  t.end();
});
