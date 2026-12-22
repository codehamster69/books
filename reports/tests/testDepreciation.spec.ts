import {
  getDepreciationSchedule,
  postDepreciation,
} from 'models/baseModels/FixedAsset/posting';
import { getAssetStatus } from 'models/baseModels/FixedAsset/FixedAsset';
import { ModelNameEnum } from 'models/types';
import {
  getIncomeTaxDepreciation,
  IncomeTaxDepreciation,
} from 'reports/Depreciation/IncomeTaxDepreciation';
import { DepreciationSchedule } from 'reports/Depreciation/DepreciationSchedule';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

async function getAccount(accountType: string) {
  const [row] = await fyo.db.getAllRaw(ModelNameEnum.Account, {
    filters: { accountType, isGroup: false },
    orderBy: 'name',
    order: 'asc',
  });
  return String(row.name);
}

async function asset(name: string, values: Record<string, unknown>) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.FixedAsset, {
    name,
    assetAccount: await getAccount('Fixed Asset'),
    depreciationAccount: await getAccount('Depreciation'),
    accumulatedDepreciationAccount: await getAccount(
      'Accumulated Depreciation'
    ),
    ...values,
  });
  await doc.runFormulas();
  await doc.sync();
  return doc;
}

async function refused(
  t: test.Test,
  action: () => Promise<unknown>,
  match: RegExp,
  message: string
) {
  try {
    await action();
    t.fail(message);
  } catch (error) {
    t.match(String(error), match, message);
  }
}

const day = (value: string) => new Date(`${value}T00:00:00`);

test('nothing on the register', async (t) => {
  t.equal((await getDepreciationSchedule(fyo, 2025)).length, 0);
  t.equal((await getIncomeTaxDepreciation(fyo, 2025)).length, 0);
  await refused(
    t,
    () => postDepreciation(fyo, 2025),
    /no depreciation/,
    'nothing to post'
  );
});

test('validation', async (t) => {
  const base = {
    purchaseDate: day('2025-04-01'),
    cost: fyo.pesa(1000),
    usefulLifeYears: 3,
  };
  await refused(
    t,
    () => asset('Bad', { ...base, cost: fyo.pesa(0) }),
    /more than zero/,
    'zero cost'
  );
  await refused(
    t,
    () => asset('Bad', { ...base, putToUseDate: day('2025-03-31') }),
    /before Purchase/,
    'used before bought'
  );
  await refused(
    t,
    () => asset('Bad', { ...base, openingDepreciation: fyo.pesa(1) }),
    /openingDate|Opening|Date/,
    'opening depreciation needs a date'
  );
  await refused(
    t,
    () => asset('Bad', { ...base, method: 'Written Down Value' }),
    /ratePercent|rate|Rate/,
    'WDV needs a rate'
  );
});

test('setup assets', async (t) => {
  // 950 depreciable over 3 years: 316.67, 316.67, 316.66
  await asset('Chair', {
    purchaseDate: day('2022-04-01'),
    cost: fyo.pesa(1000),
    usefulLifeYears: 3,
    taxBlock: 'furniture',
  });
  // 182 of 365 days in use in 2025-26
  await asset('Laptop', {
    purchaseDate: day('2025-10-01'),
    cost: fyo.pesa(73000),
    method: 'Written Down Value',
    ratePercent: 40,
    taxBlock: 'computer',
  });
  // Sold on 1 July 2025: 91 days (April to June), WDV 10%
  await asset('Old Machine', {
    purchaseDate: day('2024-04-01'),
    cost: fyo.pesa(36500),
    method: 'Written Down Value',
    ratePercent: 10,
    saleDate: day('2025-07-01'),
    saleAmount: fyo.pesa(40000),
    taxBlock: 'plant-general',
  });
  // Brought in from older books
  await asset('Van', {
    purchaseDate: day('2020-04-01'),
    cost: fyo.pesa(100000),
    usefulLifeYears: 8,
    openingDepreciation: fyo.pesa(59375),
    openingDate: day('2025-04-01'),
  });
  t.pass('assets saved');
});

test('book depreciation', async (t) => {
  const byName = async (year: number) =>
    new Map(
      (await getDepreciationSchedule(fyo, year)).map((l) => [l.asset, l])
    );

  const chair = [];
  for (const year of [2022, 2023, 2024, 2025]) {
    chair.push((await byName(year)).get('Chair')!.depreciation);
  }
  t.deepEqual(chair, [31667, 31667, 31666, 0], 'last year absorbs rounding');

  const lines = await byName(2025);
  t.equal(lines.get('Laptop')!.depreciation, 1456000, '73000*40%*182/365');
  t.equal(lines.get('Laptop')!.additions, 7300000);
  const machine = lines.get('Old Machine')!;
  t.equal(machine.depreciation, 81900, '32850*10%*91/365, stops at sale');
  t.equal(machine.disposals, 3650000);
  t.equal(machine.closingAccumulated, 0);
  t.equal(machine.netBookValue, 0);
  const van = lines.get('Van')!;
  t.equal(van.openingAccumulated, 5937500);
  t.equal(van.depreciation, 1187500, '95000/8');
  t.notOk((await byName(2024)).get('Van'), 'not before its opening date');
  t.notOk((await byName(2026)).get('Old Machine'), 'gone after the sale year');
  t.equal(
    getAssetStatus({
      cost: 100000,
      purchaseDate: '2022-04-01',
      putToUseDate: '2022-04-01',
      openingDepreciation: 0,
      method: 'Straight Line',
      usefulLifeYears: 3,
      residualPercent: 5,
      ratePercent: 0,
    }),
    'Fully Depreciated'
  );
});

const posted = async () =>
  await fyo.db.getAllRaw(ModelNameEnum.JournalEntry, {
    fields: ['name', 'date', 'submitted', 'cancelled'],
    filters: { entryType: 'Depreciation Entry' },
  });

test('posting once per year, cancel frees it', async (t) => {
  await refused(
    t,
    () => postDepreciation(fyo, 2090),
    /after the financial year ends/,
    'unfinished year'
  );
  const name = await postDepreciation(fyo, 2025);
  const [entry] = await posted();
  t.equal(entry.date, '2026-03-31');
  t.ok(entry.submitted);

  const rows = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['debit', 'credit'],
    filters: { referenceName: name },
  });
  const total = (key: 'debit' | 'credit') =>
    rows.reduce((s, r) => s.add(fyo.pesa(String(r[key]))), fyo.pesa(0)).float;
  t.equal(rows.length, 2, 'one line per account pair');
  // 14560 + 819 + 11875
  t.equal(total('debit'), 27254);
  t.equal(total('credit'), 27254);

  await refused(
    t,
    () => postDepreciation(fyo, 2025),
    /already posted/,
    'not twice'
  );
  const doc = await fyo.doc.getDoc(ModelNameEnum.JournalEntry, name);
  t.notOk(doc.duplicate().depreciationYear, 'a copy is an ordinary entry');

  const laptop = await fyo.doc.getDoc(ModelNameEnum.FixedAsset, 'Laptop');
  await refused(
    t,
    async () => await laptop.setAndSync('cost', fyo.pesa(80000)),
    /already posted/,
    'posted year cannot be changed'
  );
  await laptop.load();
  await refused(t, () => laptop.delete(), /already posted/, 'cannot delete');
  await laptop.set('saleDate', day('2026-06-01'));
  await laptop.sync();
  t.pass('a sale after the posted year is allowed');

  await doc.cancel();
  const again = await postDepreciation(fyo, 2025);
  t.notEqual(again, name, 'posted again after cancel');
});

test('income tax blocks', async (t) => {
  const byBlock = async (year: number) =>
    new Map(
      (await getIncomeTaxDepreciation(fyo, year)).map((l) => [l.block, l])
    );

  let lines = await byBlock(2025);
  // Put to use 1 October: 182 days, full rate
  t.equal(lines.get('computer')!.additionsFull, 7300000);
  t.equal(lines.get('computer')!.depreciation, 2920000);
  // Proceeds above the block: gain, no depreciation
  const plant = lines.get('plant-general')!;
  t.equal(plant.openingWdv, 3102500, '36500 less 15%');
  t.equal(plant.shortTermGain, 897500);
  t.equal(plant.depreciation, 0);
  t.equal(plant.closingWdv, 0);
  // Chain: 1000 at 10% for 2022, 2023, 2024
  t.equal(lines.get('furniture')!.openingWdv, 72900);

  await asset('Desk', {
    purchaseDate: day('2025-10-05'),
    cost: fyo.pesa(2000),
    usefulLifeYears: 10,
    taxBlock: 'furniture',
  });
  const opening = fyo.doc.getNewDoc(ModelNameEnum.TaxBlockOpening, {
    taxBlock: 'furniture',
    startYear: 2025,
    openingWdv: fyo.pesa(5000),
  });
  await opening.sync();
  await refused(
    t,
    () =>
      fyo.doc
        .getNewDoc(ModelNameEnum.TaxBlockOpening, {
          taxBlock: 'furniture',
          startYear: 2024,
          openingWdv: fyo.pesa(1),
        })
        .sync(),
    /already has/,
    'one opening per block'
  );
  lines = await byBlock(2025);
  const furniture = lines.get('furniture')!;
  t.equal(furniture.openingWdv, 500000, 'opening replaces earlier assets');
  t.equal(furniture.additionsHalf, 200000, 'under 180 days');
  t.equal(furniture.depreciation, 60000, '500 + 100');
  t.equal((await byBlock(2026)).get('furniture')!.openingWdv, 640000);
  t.notOk((await byBlock(2024)).get('furniture'), 'before the opening year');
});

test('both reports build', async (t) => {
  for (const Report of [DepreciationSchedule, IncomeTaxDepreciation]) {
    const report = new Report(fyo);
    await report.initialize();
    await report.set('financialYear', '2025');
    t.ok(report.reportData.length > 1, Report.reportName);
  }
});

closeTestFyo(fyo, __filename);
