import { t } from 'fyo';
import { DocValueMap } from 'fyo/core/types';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { codeStateMap } from 'regional/in';
import { getB2clThreshold, resolveStateName } from 'regional/in/gst-rules';
import { isZeroRated, SupplyType } from 'regional/in/gstSupply';
import { Report } from 'reports/Report';
import { ColumnField, ReportData, ReportRow } from 'reports/types';
import { Field, OptionField } from 'schemas/types';
import getGSTRExportActions, { getRowsByTaxRate } from './gstExporter';

/**
 * Date filter for a GST period of whole days in the user's time zone.
 * Invoice dates are stored as UTC timestamps (an invoice made at 6 pm IST on
 * the 30th is "...30T12:30:00.000Z"), so comparing them with a bare
 * "<= 2026-11-30" left out every invoice on the period's last day, and
 * invoices made just after local midnight fell into the previous day.
 */
export function gstPeriodFilter(fromDate?: string, toDate?: string): string[] {
  const date: string[] = [];
  if (toDate) {
    const end = DateTime.fromISO(toDate).startOf('day').plus({ days: 1 });
    date.push('<', end.toUTC().toISO()!);
  }
  if (fromDate) {
    const start = DateTime.fromISO(fromDate).startOf('day');
    date.push('>=', start.toUTC().toISO()!);
  }
  return date;
}
import { GSTRRow, GSTRType, TransferType, TransferTypeEnum } from './types';

/** Invoice value before GST, after discounts given before tax. */
function getTaxableValue(entry: Invoice) {
  const net = (entry.items ?? []).reduce(
    (sum, item) => sum.add(entry.getItemTaxableAmount(item)),
    entry.fyo.pesa(0)
  );
  if (entry.discountAfterTax) {
    return net;
  }
  const discount = entry.getInvoiceDiscountAmount();
  return net.sub(entry.isReturn ? discount.abs().neg() : discount);
}

export abstract class BaseGSTR extends Report {
  place?: string;
  toDate?: string;
  fromDate?: string;
  transferType?: TransferType;
  usePagination = true;
  gstrRows?: GSTRRow[];
  loading = false;

  abstract gstrType: GSTRType;

  get transferTypeMap(): Record<string, string> {
    if (this.gstrType === 'GSTR-2') {
      return {
        B2B: 'B2B',
      };
    }

    return {
      B2B: 'B2B',
      B2CL: 'B2C-Large',
      B2CS: 'B2C-Small',
      EXP: 'Exports',
      NR: 'Nil Rated, Exempted and Non GST supplies',
    };
  }

  get schemaName() {
    if (this.gstrType === 'GSTR-1') {
      return ModelNameEnum.SalesInvoice;
    }

    return ModelNameEnum.PurchaseInvoice;
  }

  async setReportData(): Promise<void> {
    this.loading = true;
    const gstrRows = await this.getGstrRows();
    const filteredRows = this.filterGstrRows(gstrRows);
    this.gstrRows = filteredRows;
    // One line per tax rate, as the GST portal asks for
    this.reportData = this.getReportDataFromGSTRRows(
      await getRowsByTaxRate(this)
    );
    this.loading = false;
  }

  getReportDataFromGSTRRows(gstrRows: GSTRRow[]): ReportData {
    const reportData: ReportData = [];
    for (const row of gstrRows) {
      const reportRow: ReportRow = { cells: [] };

      for (const { fieldname, fieldtype, width } of this.columns) {
        const align = ['Currency', 'Int', 'Float'].includes(fieldtype)
          ? 'right'
          : 'left';

        const rawValue = row[fieldname as keyof GSTRRow];
        let value = '';
        if (rawValue !== undefined) {
          value = this.fyo.format(rawValue, fieldtype);
        }

        reportRow.cells.push({
          align,
          rawValue,
          value,
          width: width ?? 1,
        });
      }

      reportData.push(reportRow);
    }

    return reportData;
  }

  filterGstrRows(gstrRows: GSTRRow[]) {
    return gstrRows.filter((row) => {
      let allow = true;
      if (this.place) {
        allow &&= codeStateMap[this.place] === row.place;
      }
      this.place;
      return (allow &&= this.transferFilterFunction(row));
    });
  }

  get transferFilterFunction(): (row: GSTRRow) => boolean {
    if (this.transferType === 'B2B') {
      return (row) => !!row.gstin;
    }

    if (this.transferType === 'B2CL') {
      return (row) =>
        !row.gstin && row.supplyType !== 'Export' && isB2CLRow(row);
    }

    if (this.transferType === 'B2CS') {
      return (row) =>
        !row.gstin && row.supplyType !== 'Export' && !isB2CLRow(row);
    }

    if (this.transferType === 'EXP') {
      return (row) => row.supplyType === 'Export';
    }

    if (this.transferType === 'NR') {
      // Nil rated and exempted goods; exports without tax are zero-rated.
      return (row) => row.rate === 0 && !isZeroRated(row.supplyType);
    }

    return () => true;
  }

  /**
   * Invoices in the date range, loaded in bulk: one query for the invoices,
   * one per child table (in chunks), one for parties and one for addresses,
   * instead of several queries per invoice. Docs are built the way
   * Doc.load builds them, so model logic (discounts, returns) is unchanged.
   */
  _invoiceDocs: Map<string, Invoice> = new Map();
  _partyMap: Map<
    string,
    { gstin?: string; address?: string; gstType?: string }
  > = new Map();
  _addressMap: Map<string, { pos?: string; state?: string }> = new Map();

  getInvoiceDoc(name: string): Invoice | undefined {
    return this._invoiceDocs.get(name);
  }

  async loadInvoiceDocs(): Promise<Invoice[]> {
    const date = gstPeriodFilter(this.fromDate, this.toDate);

    const schema = this.fyo.schemaMap[this.schemaName]!;
    const tableFields = schema.fields.filter(
      (f) => f.fieldtype === 'Table'
    ) as (typeof schema.fields[number] & { target: string })[];
    const fields = schema.fields
      .filter((f) => !f.computed && f.fieldtype !== 'Table')
      .map((f) => f.fieldname);

    const raws = await this.fyo.db.getAllRaw(this.schemaName, {
      fields,
      filters: { date, submitted: true, cancelled: false },
    });
    const names = raws.map((r) => r.name as string);
    const byName = new Map(raws.map((r) => [r.name as string, r]));

    for (const field of tableFields) {
      for (const raw of raws) {
        raw[field.fieldname] = [] as unknown as string;
      }

      for (const chunk of chunked(names, 500)) {
        const children = await this.fyo.db.getAllRaw(field.target, {
          fields: ['*'],
          filters: { parent: ['in', chunk] },
          orderBy: 'idx',
          order: 'asc',
        });

        for (const child of children) {
          const parent = byName.get(child.parent as string);
          (parent?.[field.fieldname] as unknown as unknown[])?.push(child);
        }
      }
    }

    await this._loadPartiesAndAddresses(
      raws.map((r) => r.party as string),
      raws.map((r) => r.billingAddress as string | undefined)
    );

    this._invoiceDocs = new Map();
    const docs: Invoice[] = [];
    for (const raw of raws) {
      const data = this.fyo.db.converter.toDocValueMap(
        this.schemaName,
        raw
      ) as DocValueMap;
      const doc = this.fyo.doc.getNewDoc(this.schemaName, {}, false) as Invoice;
      await doc._syncValues(data);
      this._invoiceDocs.set(doc.name!, doc);
      docs.push(doc);
    }

    return docs;
  }

  async _loadPartiesAndAddresses(
    partyNames: string[],
    billingAddresses: (string | undefined)[]
  ) {
    this._partyMap = new Map();
    this._addressMap = new Map();
    const unique = [...new Set(partyNames.filter(Boolean))];
    for (const chunk of chunked(unique, 500)) {
      const parties = await this.fyo.db.getAllRaw(ModelNameEnum.Party, {
        fields: ['name', 'gstin', 'address', 'gstType'],
        filters: { name: ['in', chunk] },
      });
      for (const p of parties) {
        this._partyMap.set(p.name as string, {
          gstin: (p.gstin as string) || undefined,
          address: (p.address as string) || undefined,
          gstType: (p.gstType as string) || undefined,
        });
      }
    }

    const addressNames = new Set<string>();
    for (const p of this._partyMap.values()) {
      if (p.address) {
        addressNames.add(p.address);
      }
    }
    for (const address of billingAddresses) {
      if (address) {
        addressNames.add(address);
      }
    }
    await this._loadAddresses([...addressNames]);
  }

  async _loadAddresses(names: string[]) {
    const fields = ['name', 'pos', 'state'].filter((f) =>
      this.fyo.schemaMap[ModelNameEnum.Address]?.fields.some(
        (field) => field.fieldname === f
      )
    );
    for (const chunk of chunked(names, 500)) {
      const rows = await this.fyo.db.getAllRaw(ModelNameEnum.Address, {
        fields,
        filters: { name: ['in', chunk] },
      });
      for (const a of rows) {
        this._addressMap.set(a.name as string, {
          pos: (a.pos as string) || undefined,
          state: (a.state as string) || undefined,
        });
      }
    }
  }

  async getGstrRows(): Promise<GSTRRow[]> {
    const docs = await this.loadInvoiceDocs();

    const gstin = (await this.fyo.getValue(
      ModelNameEnum.AccountingSettings,
      'gstin'
    )) as string | null;

    return docs.map((entry) => this.getGstrRowFromDoc(entry, gstin));
  }

  getGstrRowFromDoc(entry: Invoice, gstin: string | null): GSTRRow {
    const party = this._partyMap.get(entry.party!) ?? {};

    const isSales = this.gstrType === 'GSTR-1';
    const supplyType = ((isSales && entry.get('supplyType')) ||
      'Regular') as SupplyType;
    const isAbroad = isSales
      ? supplyType === 'Export'
      : party.gstType === 'Overseas';
    const rate = entry.exchangeRate ?? 1;

    const companyState = resolveStateName(gstin?.slice(0, 2));
    let place =
      resolveStateName(entry.placeOfSupply) || resolveStateName(entry.pos);
    const address = (entry.billingAddress || party.address) as
      | string
      | undefined;
    if (!place && address) {
      const values = this._addressMap.get(address);
      place = resolveStateName(values?.pos) || resolveStateName(values?.state);
    }
    place ||= resolveStateName(party.gstin?.slice(0, 2)) || companyState;
    if (isAbroad) {
      place = isSales ? 'Other Country' : companyState;
    }

    const gstrRow: GSTRRow = {
      gstin: party.gstin ?? '',
      partyName: entry.party!,
      docName: entry.name!,
      // Purchases are reported under the supplier's bill number and date.
      invNo: (entry.get('billNo') as string | undefined) || entry.name!,
      invDate: (entry.get('billDate') as Date | undefined) || entry.date!,
      rate: 0,
      reverseCharge: !isSales && entry.get('reverseCharge') ? 'Y' : 'N',
      supplyType,
      inState:
        !!companyState &&
        companyState === place &&
        !isAbroad &&
        !isZeroRated(supplyType),
      place,
      invAmt: entry.grandTotal?.mul(rate).float ?? 0,
      taxVal: getTaxableValue(entry).mul(rate).float,
    };

    this.setTaxValuesOnGSTRRow(entry, gstrRow);
    return gstrRow;
  }

  setTaxValuesOnGSTRRow(entry: Invoice, gstrRow: GSTRRow) {
    const exchangeRate = entry.exchangeRate ?? 1;
    for (const tax of entry.taxes ?? []) {
      switch (tax.account) {
        case 'IGST':
          gstrRow.igstAmt = tax.amount?.mul(exchangeRate).float;
          break;
        case 'CGST':
          gstrRow.cgstAmt = tax.amount?.mul(exchangeRate).float;
          break;
        case 'SGST':
          gstrRow.sgstAmt = tax.amount?.mul(exchangeRate).float;
          break;
        case 'Nil Rated':
          gstrRow.nilRated = true;
          continue;
        case 'Exempt':
          gstrRow.exempt = true;
          continue;
        case 'Non GST':
          gstrRow.nonGST = true;
          continue;
        default:
          continue;
      }
      gstrRow.rate += tax.rate ?? 0;
    }
  }

  setDefaultFilters() {
    if (!this.toDate) {
      this.toDate = DateTime.local().toISODate();
    }

    if (!this.fromDate) {
      this.fromDate = DateTime.local().minus({ months: 3 }).toISODate();
    }

    if (!this.transferType) {
      this.transferType = 'B2B';
    }
  }

  getFilters(): Field[] {
    const transferTypeMap = this.transferTypeMap;
    const options = Object.keys(transferTypeMap).map((k) => ({
      value: k,
      label: transferTypeMap[k],
    }));

    return [
      {
        fieldtype: 'Select',
        label: t`Transfer Type`,
        placeholder: t`Transfer Type`,
        fieldname: 'transferType',
        options,
      } as OptionField,
      {
        fieldtype: 'AutoComplete',
        label: t`Place`,
        placeholder: t`Place`,
        fieldname: 'place',
        options: Object.keys(codeStateMap).map((code) => {
          return {
            value: code,
            label: codeStateMap[code],
          };
        }),
      } as OptionField,
      {
        fieldtype: 'Date',
        label: t`From Date`,
        placeholder: t`From Date`,
        fieldname: 'fromDate',
      },
      {
        fieldtype: 'Date',
        label: t`To Date`,
        placeholder: t`To Date`,
        fieldname: 'toDate',
      },
    ];
  }

  getColumns(): ColumnField[] | Promise<ColumnField[]> {
    const columns = [
      {
        label: t`Party`,
        fieldtype: 'Data',
        fieldname: 'partyName',
        width: 1.5,
      },
      {
        label: t`Invoice No.`,
        fieldname: 'invNo',
        fieldtype: 'Data',
      },
      {
        label: t`Invoice Value`,
        fieldname: 'invAmt',
        fieldtype: 'Currency',
      },
      {
        label: t`Invoice Date`,
        fieldname: 'invDate',
        fieldtype: 'Date',
      },
      {
        label: t`Place of supply`,
        fieldname: 'place',
        fieldtype: 'Data',
      },
      {
        label: t`Rate`,
        fieldname: 'rate',
        width: 0.5,
      },
      {
        label: t`Taxable Value`,
        fieldname: 'taxVal',
        fieldtype: 'Currency',
      },
      {
        label: t`Reverse Chrg.`,
        fieldname: 'reverseCharge',
        fieldtype: 'Data',
      },
      {
        label: t`Integrated Tax`,
        fieldname: 'igstAmt',
        fieldtype: 'Currency',
      },
      {
        label: t`Central Tax`,
        fieldname: 'cgstAmt',
        fieldtype: 'Currency',
      },
      {
        label: t`State Tax`,
        fieldname: 'sgstAmt',
        fieldtype: 'Currency',
      },
    ] as ColumnField[];

    const transferType = this.transferType ?? TransferTypeEnum.B2B;
    if (transferType === TransferTypeEnum.B2B) {
      columns.unshift({
        label: t`GSTIN No.`,
        fieldname: 'gstin',
        fieldtype: 'Data',
        width: 1.5,
      });
    }

    return columns;
  }

  getActions(): Action[] {
    return getGSTRExportActions(this);
  }
}

/** Inter-state and above the B2CL limit in force on the invoice date. */
export function isB2CLRow(row: GSTRRow): boolean {
  const date = DateTime.fromJSDate(row.invDate).toISODate();
  return !row.inState && Math.abs(row.invAmt) > Number(getB2clThreshold(date));
}

function chunked<T>(list: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < list.length; i += size) {
    chunks.push(list.slice(i, i + size));
  }
  return chunks;
}
