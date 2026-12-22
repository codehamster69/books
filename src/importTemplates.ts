import { ModelNameEnum } from 'models/types';
import { OptionField, TargetField } from 'schemas/types';
import { Importer, TemplateField } from 'src/importer';
import { generateXLSX } from 'utils/xlsx';

/**
 * Excel templates for data that doesn't come from Tally.
 *
 * Only the *selection* of columns and the example values are listed here, all
 * labels, types, requiredness and allowed values are read from the importer's
 * own template fields at runtime so they can't drift from the schemas.
 */
export type ImportTemplateSpec = {
  schemaName: string;
  /**
   * Importer field keys (`Schema.fieldname`) in column order.
   */
  fieldKeys: string[];
  /**
   * One or more rows of example values by field key. Invoices and journal
   * entries have one row per line, so they may have more than one.
   */
  exampleRows: Record<string, string>[];
  /**
   * Extra lines shown at the top of the Instructions sheet.
   */
  notes: string[];
};

export type ImportTemplateData = {
  /**
   * Rows of sheet 1: schema labels, field labels, field keys. The importer
   * recognises the field key row and assigns columns from it.
   */
  headerRows: string[][];
  exampleRows: string[][];
  instructionRows: string[][];
};

const entry = 'JournalEntry';
const sinv = 'SalesInvoice';
const pinv = 'PurchaseInvoice';

export const importTemplateSpecs: ImportTemplateSpec[] = [
  {
    schemaName: ModelNameEnum.Party,
    fieldKeys: [
      'Party.name',
      'Party.role',
      'Party.gstType',
      'Party.gstin',
      'Party.email',
      'Party.phone',
      'Party.address',
      'Party.defaultAccount',
      'Party.currency',
    ],
    exampleRows: [
      {
        'Party.name': 'Sample Traders',
        'Party.role': 'Customer',
        'Party.gstType': 'Registered Regular',
        'Party.gstin': '27AAPFU0939F1ZV',
        'Party.email': 'accounts@sampletraders.example',
        'Party.phone': '9876543210',
        'Party.currency': 'INR',
      },
    ],
    notes: [
      'State and postal address are stored on an Address. Import Addresses first (Import Type: Address), then put the Address name in the Address column.',
      'Opening balances are not stored on a party. Use the Journal Entry (opening balances) template, with the party account as Debtors or Creditors.',
    ],
  },
  {
    schemaName: ModelNameEnum.Item,
    fieldKeys: [
      'Item.name',
      'Item.description',
      'Item.for',
      'Item.itemType',
      'Item.unit',
      'Item.rate',
      'Item.hsnCode',
      'Item.tax',
      'Item.incomeAccount',
      'Item.expenseAccount',
      'Item.barcode',
    ],
    exampleRows: [
      {
        'Item.name': 'Sample Item',
        'Item.description': 'Sample item description',
        'Item.for': 'Both',
        'Item.itemType': 'Product',
        'Item.unit': 'Unit',
        'Item.rate': '500',
        'Item.hsnCode': '998313',
        'Item.incomeAccount': 'Sales',
        'Item.expenseAccount': 'Cost of Goods Sold',
      },
    ],
    notes: [
      'Tax is the name of an existing Tax (GST tax template). Create or import Taxes first.',
    ],
  },
  {
    schemaName: ModelNameEnum.Account,
    fieldKeys: [
      'Account.name',
      'Account.rootType',
      'Account.parentAccount',
      'Account.accountType',
      'Account.isGroup',
    ],
    exampleRows: [
      {
        'Account.name': 'Sample Expenses',
        'Account.rootType': 'Expense',
        'Account.parentAccount': 'Indirect Expenses',
        'Account.isGroup': '0',
      },
    ],
    notes: [
      'Parent Account must already exist, or appear in an earlier row of the same file.',
    ],
  },
  {
    schemaName: ModelNameEnum.JournalEntry,
    fieldKeys: [
      `${entry}.name`,
      `${entry}.entryType`,
      `${entry}.date`,
      `${entry}.numberSeries`,
      `${entry}.userRemark`,
      'JournalEntryAccount.account',
      'JournalEntryAccount.debit',
      'JournalEntryAccount.credit',
    ],
    exampleRows: [
      {
        [`${entry}.name`]: 'OPENING-1',
        [`${entry}.entryType`]: 'Opening Entry',
        [`${entry}.date`]: '2024-04-01',
        [`${entry}.numberSeries`]: 'JV-',
        [`${entry}.userRemark`]: 'Opening balances',
        'JournalEntryAccount.account': 'Cash',
        'JournalEntryAccount.debit': '10000',
        'JournalEntryAccount.credit': '0',
      },
      {
        [`${entry}.name`]: 'OPENING-1',
        'JournalEntryAccount.account': 'Reserves and Surplus',
        'JournalEntryAccount.debit': '0',
        'JournalEntryAccount.credit': '10000',
      },
    ],
    notes: [
      'One row per account line. Rows with the same Name belong to one entry, and total debit must equal total credit.',
      'Repeat the entry level columns (Entry Type, Date, ...) on every row of an entry, or at least on the first.',
    ],
  },
  {
    schemaName: ModelNameEnum.SalesInvoice,
    fieldKeys: [
      `${sinv}.name`,
      `${sinv}.numberSeries`,
      `${sinv}.date`,
      `${sinv}.party`,
      `${sinv}.account`,
      'SalesInvoiceItem.item',
      'SalesInvoiceItem.description',
      'SalesInvoiceItem.quantity',
      'SalesInvoiceItem.rate',
      'SalesInvoiceItem.account',
      'SalesInvoiceItem.tax',
      'SalesInvoiceItem.hsnCode',
    ],
    exampleRows: [
      {
        [`${sinv}.name`]: 'INV-1',
        [`${sinv}.numberSeries`]: 'SINV-',
        [`${sinv}.date`]: '2024-04-15',
        [`${sinv}.party`]: 'Sample Traders',
        [`${sinv}.account`]: 'Debtors',
        'SalesInvoiceItem.item': 'Sample Item',
        'SalesInvoiceItem.quantity': '2',
        'SalesInvoiceItem.rate': '500',
        'SalesInvoiceItem.account': 'Sales',
      },
    ],
    notes: [
      'One row per invoice line. Rows with the same Name belong to one invoice, repeat the invoice level columns on every row.',
      'Party and Item must already exist. Import Parties and Items first.',
    ],
  },
  {
    schemaName: ModelNameEnum.PurchaseInvoice,
    fieldKeys: [
      `${pinv}.name`,
      `${pinv}.numberSeries`,
      `${pinv}.date`,
      `${pinv}.party`,
      `${pinv}.account`,
      'PurchaseInvoiceItem.item',
      'PurchaseInvoiceItem.description',
      'PurchaseInvoiceItem.quantity',
      'PurchaseInvoiceItem.rate',
      'PurchaseInvoiceItem.account',
      'PurchaseInvoiceItem.tax',
      'PurchaseInvoiceItem.hsnCode',
    ],
    exampleRows: [
      {
        [`${pinv}.name`]: 'BILL-1',
        [`${pinv}.numberSeries`]: 'PINV-',
        [`${pinv}.date`]: '2024-04-15',
        [`${pinv}.party`]: 'Sample Supplier',
        [`${pinv}.account`]: 'Creditors',
        'PurchaseInvoiceItem.item': 'Sample Item',
        'PurchaseInvoiceItem.quantity': '2',
        'PurchaseInvoiceItem.rate': '300',
        'PurchaseInvoiceItem.account': 'Cost of Goods Sold',
      },
    ],
    notes: [
      'One row per bill line. Rows with the same Name belong to one invoice, repeat the invoice level columns on every row.',
      'Party and Item must already exist. Import Parties and Items first.',
    ],
  },
];

export function getImportTemplateSpec(
  schemaName: string
): ImportTemplateSpec | undefined {
  return importTemplateSpecs.find((s) => s.schemaName === schemaName);
}

export function getImportTemplateFields(
  importer: Importer,
  spec: ImportTemplateSpec
): TemplateField[] {
  const fields: TemplateField[] = [];
  for (const key of spec.fieldKeys) {
    const tf = importer.templateFieldsMap.get(key);
    if (!tf) {
      throw new Error(
        `Import template field ${key} is not an importer field of ${importer.schemaName}`
      );
    }

    fields.push(tf);
  }

  return fields;
}

export function getImportTemplateData(
  importer: Importer,
  spec: ImportTemplateSpec
): ImportTemplateData {
  const fields = getImportTemplateFields(importer, spec);
  const headerRows = [
    fields.map((f) => f.schemaLabel),
    fields.map((f) => f.label),
    fields.map((f) => f.fieldKey),
  ];

  const exampleRows = spec.exampleRows.map((row) =>
    fields.map((f) => row[f.fieldKey] ?? '')
  );

  const instructionRows: string[][] = [];
  for (const note of spec.notes) {
    instructionRows.push([note]);
  }
  if (spec.notes.length) {
    instructionRows.push([]);
  }

  instructionRows.push([
    'Column',
    'Field key',
    'Required',
    'Type',
    'Allowed values',
    'Example',
  ]);
  fields.forEach((f, i) => {
    instructionRows.push([
      getLabel(f),
      f.fieldKey,
      f.required ? 'Yes' : 'No',
      f.fieldtype,
      getAllowedValues(f, importer),
      exampleRows.find((r) => r[i])?.[i] ?? '',
    ]);
  });

  instructionRows.push([], ['Example']);
  instructionRows.push(fields.map(getLabel), ...exampleRows);

  return { headerRows, exampleRows, instructionRows };
}

export async function generateImportTemplateXLSX(
  importer: Importer
): Promise<Uint8Array | null> {
  const spec = getImportTemplateSpec(importer.schemaName);
  if (!spec) {
    return null;
  }

  const { headerRows, instructionRows } = getImportTemplateData(importer, spec);
  return await generateXLSX([
    { name: 'Template', rows: headerRows },
    { name: 'Instructions', rows: instructionRows },
  ]);
}

function getLabel(field: TemplateField): string {
  return field.parentSchemaChildField
    ? `${field.label} (${field.parentSchemaChildField.label})`
    : field.label;
}

function getAllowedValues(field: TemplateField, importer: Importer): string {
  switch (field.fieldtype) {
    case 'Select':
    case 'AutoComplete': {
      const options = (field as OptionField).options ?? [];
      if (!options.length) {
        return 'Text';
      }
      return options.map((o) => o.value).join(' | ');
    }
    case 'Link': {
      const target = (field as TargetField).target;
      const label = importer.fyo.schemaMap[target]?.label ?? target;
      return `Name of an existing ${label}`;
    }
    case 'Check':
      return 'Yes or No';
    case 'Date':
      return 'Day first, such as 31/12/2026, or 2026-12-31';
    case 'Datetime':
      return 'Day first, such as 31/12/2026, or 2026-12-31. A time may follow';
    case 'Currency':
    case 'Float':
    case 'Int':
      return 'A number, such as 1250.50 or 1,250.50';
    default:
      return 'Text';
  }
}
