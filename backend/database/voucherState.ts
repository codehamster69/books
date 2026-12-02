import { ValueError } from 'fyo/utils/errors';
import type { Knex } from 'knex';
import type { Schema } from 'schemas/types';
import { sqliteTypeMap } from '../helpers';
import type { FieldValueMap } from './types';

const tableName = 'VoucherState';

const stateTypes = {
  outstandingAmount: 'text',
  stockNotTransferred: 'float',
  isReturned: 'boolean',
  isFullyReturned: 'boolean',
  isSyncedWithErp: 'boolean',
} as const;

type StateField = keyof typeof stateTypes;

const invoiceFields: StateField[] = [
  'outstandingAmount',
  'stockNotTransferred',
  'isReturned',
];
const fieldsBySchema = new Map<string, StateField[]>([
  ['SalesInvoice', [...invoiceFields, 'isFullyReturned', 'isSyncedWithErp']],
  ['PurchaseInvoice', invoiceFields],
  ['Shipment', ['isReturned']],
  ['PurchaseReceipt', ['isReturned']],
  ['SalesInvoiceItem', ['stockNotTransferred']],
  ['PurchaseInvoiceItem', ['stockNotTransferred']],
]);

const castTypes = { text: 'text', float: 'real', boolean: 'numeric' };

export async function createVoucherState(trx: Knex.Transaction): Promise<void> {
  if (await trx.schema.hasTable(tableName)) {
    return;
  }

  await trx.schema.createTable(tableName, (table) => {
    table.text('schemaName').notNullable();
    table.text('name').notNullable();
    table.primary(['schemaName', 'name']);
    for (const [field, type] of Object.entries(stateTypes)) {
      table[type](field);
    }
  });
}

export function readVoucherTable(
  knex: Knex,
  schema: Schema
): Knex.QueryBuilder {
  const allowed = fieldsBySchema.get(schema.name);
  if (!allowed) {
    return knex(schema.name);
  }

  const columns = new Set<string>();
  const stateColumns = new Set<string>();
  for (const { fieldname, fieldtype, computed } of schema.fields) {
    if (computed || !sqliteTypeMap[fieldtype]) {
      continue;
    }

    columns.add(fieldname);
    if (allowed.includes(fieldname as StateField)) {
      stateColumns.add(fieldname);
    }
  }

  if (stateColumns.size === 0) {
    return knex(schema.name);
  }

  // The outer query can filter, sort, or select any of the effective columns.
  const projected = knex({ voucher: schema.name })
    .leftJoin({ state: tableName }, (join) => {
      join
        .on('state.name', '=', 'voucher.name')
        .andOnVal('state.schemaName', '=', schema.name);
    })
    .select(
      [...columns].map((fieldname) => {
        const base = `voucher.${fieldname}`;
        if (!stateColumns.has(fieldname)) {
          return base;
        }

        const cast = castTypes[stateTypes[fieldname as StateField]];
        return knex.raw(`cast(coalesce(??, ??) as ${cast}) as ??`, [
          `state.${fieldname}`,
          base,
          fieldname,
        ]);
      })
    );
  return knex.from(projected.as(schema.name));
}

function isValidStateValue(field: StateField, value: unknown): boolean {
  switch (stateTypes[field]) {
    case 'text':
      return typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value);
    case 'float':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean' || value === 0 || value === 1;
  }
}

export async function writeVoucherState(
  trx: Knex.Transaction,
  schema: Schema,
  name: string,
  values: FieldValueMap
): Promise<void> {
  const allowed = fieldsBySchema.get(schema.name);
  if (!allowed) {
    throw new ValueError(`Voucher state is unsupported for ${schema.name}`);
  }

  const entries = Object.entries(values);
  for (const [key, value] of entries) {
    const field = key as StateField;
    if (
      !allowed.includes(field) ||
      !schema.fields.some(
        ({ fieldname, fieldtype, computed }) =>
          fieldname === field &&
          !computed &&
          sqliteTypeMap[fieldtype] === stateTypes[field]
      ) ||
      !isValidStateValue(field, value)
    ) {
      throw new ValueError(`Invalid voucher state field ${schema.name}.${key}`);
    }
  }

  if (!entries.length) {
    return;
  }

  const update = Object.fromEntries(entries);
  await trx(tableName)
    .insert({ schemaName: schema.name, name, ...update })
    .onConflict(['schemaName', 'name'])
    .merge(update);
}
