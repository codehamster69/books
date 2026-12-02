import DatabaseCore from 'backend/database/core';
import { existsSync } from 'fs';
import { link, mkdir, mkdtemp, rm } from 'fs/promises';
import { Knex } from 'knex';
import path from 'path';
import setupInstance from 'src/setup/setupInstance';
import { getTestFyo, getTestSetupWizardOptions } from 'tests/helpers';
import { unitsFromDecimal, unitsToDecimal } from 'utils/exactMoney';

const states = [
  ['27', 'Maharashtra'],
  ['29', 'Karnataka'],
  ['33', 'Tamil Nadu'],
  ['24', 'Gujarat'],
];
const rates = [5, 12, 18];
const masterCount = 120;
const bank = 'Benchmark Bank';
const user = 'bench@example.com';
const firstDate = Date.UTC(2020, 3, 1);
const lastDate = Date.UTC(2025, 2, 31);
const day = 86400000;
const zero = unitsToDecimal(0n);
const cent = unitsFromDecimal('0.01');

type Row = Record<string, string | number | null>;
type Batch = Record<string, Row[]>;

function meta(created: string) {
  return { created, modified: created, createdBy: user, modifiedBy: user };
}

function append(batch: Batch, table: string, row: Row) {
  (batch[table] ??= []).push(row);
}

async function insertBatch(trx: Knex.Transaction, batch: Batch) {
  for (const [table, rows] of Object.entries(batch)) {
    // Stay under SQLite's 999 bind parameters and 500 compound SELECT terms.
    const size = Math.min(500, Math.floor(999 / Object.keys(rows[0]).length));
    for (let i = 0; i < rows.length; i += size) {
      await trx(table).insert(rows.slice(i, i + size));
    }
  }
}

function masterData() {
  const rows: Batch = {};
  const fields = meta(new Date(firstDate).toISOString());
  for (let i = 0; i < masterCount; i++) {
    const [code, state] = states[i % states.length];
    const registered = i % 9 !== 0;
    append(rows, 'Address', {
      ...fields,
      name: `Address ${i}`,
      addressLine1: `${i + 1} Market Road`,
      city: ['Mumbai', 'Bengaluru', 'Chennai', 'Ahmedabad'][i % states.length],
      state,
      pos: state,
      country: 'India',
    });
    append(rows, 'Party', {
      ...fields,
      name: `Party ${i}`,
      address: `Address ${i}`,
      role: 'Both',
      gstType: registered ? 'Registered Regular' : 'Unregistered',
      gstin: registered
        ? `${code}ABCDE${String(i).padStart(4, '0')}F1Z5`
        : null,
      currency: 'INR',
    });
    append(rows, 'Item', {
      ...fields,
      name: `Item ${i}`,
      for: 'Both',
      unit: 'Unit',
      itemType: 'Product',
      rate: unitsToDecimal(BigInt(100 + i) * cent),
      incomeAccount: 'Sales',
      expenseAccount: 'Cost of Goods Sold',
      tax: `GST-${rates[i % rates.length]}`,
    });
  }
  return rows;
}

function addVoucher(rows: Batch, i: number, count: number) {
  const offset = Math.floor(
    ((lastDate - firstDate) / day) * (i / Math.max(1, count - 1))
  );
  const date = new Date(firstDate + offset * day).toISOString();
  const fields = meta(
    new Date(firstDate + offset * day + (i % day)).toISOString()
  );
  const sale = i % 10 < 3;
  const journal = i % 10 >= 5;
  const schema = journal
    ? 'JournalEntry'
    : sale
    ? 'SalesInvoice'
    : 'PurchaseInvoice';
  const series = journal ? 'JV-' : sale ? 'SINV-' : 'PINV-';
  const name = series + String(i + 1).padStart(8, '0');
  const posted = {
    ...fields,
    name,
    numberSeries: series,
    submitted: 1,
    cancelled: 0,
  };
  const partyId = (i + Math.floor(i / 10)) % masterCount;
  const party = journal ? null : `Party ${partyId}`;
  const postings: { account: string; debit: string; credit: string }[] = [];
  function post(account: string, amount: bigint, debit: boolean) {
    const text = unitsToDecimal(amount);
    postings.push({
      account,
      debit: debit ? text : zero,
      credit: debit ? zero : text,
    });
  }
  function child(field: string, idx: number) {
    return {
      name: `${name}-${field}-${idx}`,
      parent: name,
      parentSchemaName: schema,
      parentFieldname: field,
      idx,
    };
  }

  const price = BigInt(10001 + ((i * 97) % 500000)) * cent;
  if (journal) {
    append(rows, schema, {
      ...posted,
      date: date.slice(0, 10),
      entryType: 'Journal Entry',
    });
    post('Cash', price, i % 2 === 0);
    post(bank, price, i % 2 !== 0);
    postings.forEach((line, idx) =>
      append(rows, 'JournalEntryAccount', {
        ...child('accounts', idx),
        ...line,
      })
    );
  } else {
    const account = sale ? 'Debtors' : 'Creditors';
    const itemAccount = sale ? 'Sales' : 'Cost of Goods Sold';
    const itemId = i % masterCount;
    const rate = rates[itemId % rates.length];
    const local = partyId % states.length === 0;
    const tax = `${local ? 'GST' : 'IGST'}-${rate}`;
    const quantity = (i % 7) + 1;
    const subtotal = price * BigInt(quantity);
    const taxAmount = (subtotal * BigInt(rate)) / 100n;
    const grand = subtotal + taxAmount;
    append(rows, schema, {
      ...posted,
      date,
      account,
      party,
      netTotal: unitsToDecimal(subtotal),
      grandTotal: unitsToDecimal(grand),
      baseGrandTotal: unitsToDecimal(grand),
      outstandingAmount: unitsToDecimal(grand),
      exchangeRate: 1,
      currency: 'INR',
    });
    append(rows, schema + 'Item', {
      ...child('items', 0),
      item: `Item ${itemId}`,
      rate: unitsToDecimal(price),
      quantity,
      transferQuantity: quantity,
      unitConversionFactor: 1,
      amount: unitsToDecimal(subtotal),
      account: itemAccount,
      tax,
    });
    post(account, grand, sale);
    post(itemAccount, subtotal, !sale);
    const taxAccounts = local ? ['CGST', 'SGST'] : ['IGST'];
    taxAccounts.forEach((taxAccount, idx) => {
      const amount = taxAmount / BigInt(taxAccounts.length);
      append(rows, 'TaxSummary', {
        ...child('taxes', idx),
        account: taxAccount,
        rate: rate / taxAccounts.length,
        amount: unitsToDecimal(amount),
      });
      post(taxAccount, amount, !sale);
    });
  }
  postings.forEach((line, idx) =>
    append(rows, 'AccountingLedgerEntry', {
      ...fields,
      ...line,
      date,
      party,
      name: String(i * 4 + idx + 1),
      referenceType: schema,
      referenceName: name,
      reverted: 0,
    })
  );
}

async function seed(count: number, target: string) {
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new Error(
      'Usage: scripts/runner.sh scripts/bench/seed.ts N [db-path]'
    );
  }
  if (existsSync(target)) {
    throw new Error(`Database already exists: ${target}`);
  }

  // setupInstance creates a new database. Publish a finished file exclusively.
  await mkdir(path.dirname(target), { recursive: true });
  const dir = await mkdtemp(path.join(path.dirname(target), '.seed-'));
  const filename = path.join(dir, 'company.db');
  try {
    const fyo = getTestFyo();
    try {
      await setupInstance(
        filename,
        {
          ...getTestSetupWizardOptions(),
          bankName: bank,
          email: user,
          fiscalYearStart: '2024-04-01',
          fiscalYearEnd: '2025-03-31',
        },
        fyo
      );
      await fyo.singles.AccountingSettings!.setAndSync(
        'gstin',
        '27AAAAA0000A1Z5'
      );
    } finally {
      await fyo.close();
    }

    const db = new DatabaseCore(filename);
    await db.connect();
    try {
      const knex = db.knex!;
      await knex.transaction((trx) => insertBatch(trx, masterData()));
      for (let start = 0; start < count; start += 2000) {
        const rows: Batch = {};
        for (let i = start; i < Math.min(start + 2000, count); i++) {
          addVoucher(rows, i, count);
        }
        await knex.transaction((trx) => insertBatch(trx, rows));
      }
    } finally {
      await db.close();
    }

    await link(filename, target);
    process.stdout.write(`Seeded ${count} vouchers in ${target}\n`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const count = Number(process.argv[2]);
void seed(
  count,
  path.resolve(process.argv[3] ?? `dbs/bench-${count}.db`)
).catch((error: Error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
