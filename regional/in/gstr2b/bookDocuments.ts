import type { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import {
  DEFAULT_MONEY_SCALE,
  unitsFromDecimal,
  unitsToDecimal,
} from 'utils/exactMoney';
import type { BookPurchaseDocument } from './matchGstr2b';

const scale = DEFAULT_MONEY_SCALE;

function isoDate(value: unknown): string {
  if (value instanceof Date) {
    const offset = value.getTimezoneOffset() * 60_000;
    return new Date(value.getTime() - offset).toISOString().slice(0, 10);
  }
  if (typeof value !== 'string' || !value) {
    return '';
  }
  // Date fields are plain dates; Datetime fields are UTC instants.
  return value.length === 10 ? value : isoDate(new Date(value));
}

function decimal(value: unknown) {
  return unitsToDecimal(
    unitsFromDecimal(
      value === null || value === undefined ? '0' : String(value),
      scale
    ),
    scale
  );
}

/**
 * Value the tax was charged on. netTotal is before discounts, so work back
 * from the total. A reverse charge bill's total never had the tax in it.
 */
function getTaxable(invoice: Record<string, unknown>, taxes: bigint) {
  if (invoice.discountAfterTax) {
    return decimal(invoice.netTotal);
  }
  const units = (value: unknown) =>
    unitsFromDecimal(String(value ?? '0'), scale);
  return unitsToDecimal(
    units(invoice.grandTotal) -
      units(invoice.roundOff) -
      (invoice.reverseCharge ? 0n : taxes),
    scale
  );
}

/**
 * Posted purchase invoices and returns from GST-registered suppliers, posted
 * between the two dates (inclusive), as GSTR-2B comparable documents.
 */
export async function getBookPurchaseDocuments(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<BookPurchaseDocument[]> {
  const parties = await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'gstin'],
  });
  const gstins = new Map(
    parties
      .filter(({ gstin }) => gstin)
      .map(({ name, gstin }) => [String(name), String(gstin).toUpperCase()])
  );
  if (!gstins.size) {
    return [];
  }

  const invoices = await fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
    fields: [
      'name',
      'party',
      'date',
      'billNo',
      'billDate',
      'netTotal',
      'grandTotal',
      'roundOff',
      'discountAfterTax',
      'reverseCharge',
      'returnAgainst',
    ],
    filters: {
      submitted: true,
      cancelled: false,
      // Datetimes are stored in UTC; compare against local day bounds.
      date: [
        '>=',
        DateTime.fromISO(fromDate).startOf('day').toUTC().toISO()!,
        '<',
        DateTime.fromISO(toDate)
          .plus({ days: 1 })
          .startOf('day')
          .toUTC()
          .toISO()!,
      ],
      party: ['in', [...gstins.keys()]],
    },
    orderBy: 'date',
    order: 'asc',
  });
  if (!invoices.length) {
    return [];
  }

  const taxes = await fyo.db.getAllRaw(ModelNameEnum.TaxSummary, {
    fields: ['parent', 'account', 'amount'],
    filters: {
      parent: ['in', invoices.map(({ name }) => String(name))],
      parentSchemaName: ModelNameEnum.PurchaseInvoice,
    },
  });
  const heads = new Map<string, Record<'igst' | 'cgst' | 'sgst', bigint>>();
  const allTaxes = new Map<string, bigint>();
  for (const { parent, account, amount } of taxes) {
    const amountUnits = unitsFromDecimal(String(amount ?? '0'), scale);
    allTaxes.set(
      String(parent),
      (allTaxes.get(String(parent)) ?? 0n) + amountUnits
    );
    const head = { IGST: 'igst', CGST: 'cgst', SGST: 'sgst' }[
      String(account)
    ] as 'igst' | 'cgst' | 'sgst' | undefined;
    if (!head) {
      continue;
    }
    const totals = heads.get(String(parent)) ?? {
      igst: 0n,
      cgst: 0n,
      sgst: 0n,
    };
    totals[head] += amountUnits;
    heads.set(String(parent), totals);
  }

  return invoices.map((invoice) => {
    const name = String(invoice.name);
    const totals = heads.get(name) ?? { igst: 0n, cgst: 0n, sgst: 0n };
    return {
      name,
      party: String(invoice.party),
      gstin: gstins.get(String(invoice.party))!,
      docType: invoice.returnAgainst ? 'Credit Note' : 'Invoice',
      number: String(invoice.billNo || name),
      date: isoDate(invoice.billDate) || isoDate(invoice.date),
      taxable: getTaxable(invoice, allTaxes.get(name) ?? 0n),
      igst: unitsToDecimal(totals.igst, scale),
      cgst: unitsToDecimal(totals.cgst, scale),
      sgst: unitsToDecimal(totals.sgst, scale),
      cess: unitsToDecimal(0n, scale),
    };
  });
}

/** Posted bills of entry between the two dates, known by port and number. */
export async function getBookBillsOfEntry(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<BookPurchaseDocument[]> {
  const entries = await fyo.db.getAllRaw(ModelNameEnum.BillOfEntry, {
    fields: [
      'name',
      'supplier',
      'beNumber',
      'portCode',
      'date',
      'assessableValue',
      'duty',
      'igst',
    ],
    filters: {
      submitted: true,
      cancelled: false,
      date: [
        '>=',
        fromDate,
        '<',
        DateTime.fromISO(toDate).plus({ days: 1 }).toISODate(),
      ],
    },
  });
  const units = (value: unknown) =>
    unitsFromDecimal(String(value ?? '0'), scale);
  return entries.map((entry) => ({
    name: String(entry.name),
    party: String(entry.supplier),
    gstin: String(entry.portCode).toUpperCase(),
    docType: 'Bill of Entry',
    number: String(entry.beNumber),
    date: isoDate(entry.date),
    // IGST is charged on the value and the customs duty together.
    taxable: unitsToDecimal(
      units(entry.assessableValue) + units(entry.duty),
      scale
    ),
    igst: decimal(entry.igst),
    cgst: decimal(0),
    sgst: decimal(0),
    cess: decimal(0),
  }));
}
