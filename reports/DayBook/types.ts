import type { Schema, SchemaMap } from 'schemas/types';

export interface DayBookOptions {
  fromDate: string;
  toDate: string;
  referenceType: string;
  page: number;
  pageSize: number;
  moneyScale: number;
}

export interface DayBookVoucher {
  date: string;
  referenceType: string;
  referenceName: string;
  party: string;
  debitWhole: string;
  debitFrac: string;
  creditWhole: string;
  creditFrac: string;
}

export interface DayBookPage {
  page: number;
  count: number;
  rows: DayBookVoucher[];
}

export function getVoucherSchemas(schemaMap: SchemaMap): Schema[] {
  return Object.values(schemaMap).filter(
    (schema): schema is Schema =>
      !!schema?.isSubmittable &&
      !schema.isSingle &&
      !schema.isChild &&
      !schema.isAbstract &&
      schema.fields.some(({ fieldname }) => fieldname === 'date')
  );
}
