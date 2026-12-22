import type { Fyo } from 'fyo';
import { Action } from 'fyo/model/types';
import { Verb } from 'fyo/telemetry/types';
import { DateTime } from 'luxon';
import { Invoice, TaxDetail } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { codeStateMap } from 'regional/in';
import type { SupplyType } from 'regional/in/gstSupply';
import { ExportExtention } from 'reports/types';
import { invertMap } from 'utils';
import { getCsvData, saveExportData } from '../commonExporter';
import { BaseGSTR } from './BaseGSTR';
import { GSTRRow, TransferTypeEnum } from './types';

const stateCodeMap = invertMap(codeStateMap);

interface GSTData {
  version: string;
  hash: string;
  gstin: string;
  fp: string;
  b2b?: B2BCustomer[];
  b2cl?: B2CLStateInvoiceRecord[];
  b2cs?: B2CSInvRecord[];
}

interface B2BCustomer {
  ctin: string;
  inv: B2BInvRecord[];
}

interface B2BInvRecord {
  inum: string;
  idt: string;
  val: number;
  pos: string;
  rchrg: 'Y' | 'N';
  inv_typ: string;
  itms: B2BItmRecord[];
}

interface B2BItmRecord {
  num: number;
  itm_det: {
    txval: number;
    rt: number;
    csamt: 0;
    camt: number;
    samt: number;
    iamt: number;
  };
}

interface B2CLInvRecord {
  inum: string;
  idt: string;
  val: number;
  itms: B2CLItmRecord[];
}

interface B2CLItmRecord {
  num: number;
  itm_det: {
    txval: number;
    rt: number;
    csamt: 0;
    iamt: number;
  };
}

interface B2CLStateInvoiceRecord {
  pos: string;
  inv: B2CLInvRecord[];
}

interface B2CSInvRecord {
  sply_ty: 'INTRA' | 'INTER';
  pos: string;
  typ: 'OE'; // "OE" -  Errors and omissions excepted.
  txval: number;
  rt: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
}

export default function getGSTRExportActions(report: BaseGSTR): Action[] {
  const exportExtention = ['csv', 'json'] as ExportExtention[];

  const actions: Action[] = exportExtention.map((ext) => ({
    group: `Export`,
    label: ext.toUpperCase(),
    type: 'primary',
    action: async () => {
      await exportReport(ext, report);
    },
  }));

  if (report.gstrType === 'GSTR-1') {
    actions.push({
      group: `Export`,
      label: report.fyo.t`Full GSTR-1 JSON`,
      type: 'primary',
      action: async () => {
        await exportFullGstr1(report);
      },
    });
  }

  return actions;
}

/** Every GSTR-1 section for the report's date range, in one GSTN JSON file. */
async function exportFullGstr1(report: BaseGSTR) {
  if (!(await getCanExport(report))) {
    return;
  }

  if (!(await confirmGstErrors(report.fyo, report.fromDate!, report.toDate!))) {
    return;
  }

  const { getFullGstr1Json } = await import('./gstr1Json');
  const { json, warnings } = await getFullGstr1Json(
    report.fyo,
    report.fromDate!,
    report.toDate!
  );

  const { getSavePath } = await import('src/utils/ui');
  const { filePath, canceled } = await getSavePath(
    `${report.reportName}-full`,
    'json'
  );
  if (canceled || !filePath) {
    return;
  }

  await saveExportData(json, filePath);
  if (warnings.length) {
    const { showDialog } = await import('src/utils/interactive');
    await showDialog({
      title: report.fyo.t`Exported with warnings`,
      detail: warnings.slice(0, 20).join('\n'),
      type: 'warning',
    });
  }
}

async function exportReport(extention: ExportExtention, report: BaseGSTR) {
  const canExport = await getCanExport(report);
  if (!canExport) {
    return;
  }

  const { getSavePath } = await import('src/utils/ui');
  const { filePath, canceled } = await getSavePath(
    report.reportName,
    extention
  );

  if (canceled || !filePath) {
    return;
  }

  let data = '';

  if (extention === 'csv') {
    data = await getGstrCsvData(report);
  } else if (extention === 'json') {
    data = await getGstrJsonData(report);
  }

  if (!data.length) {
    return;
  }

  await saveExportData(data, filePath);
  report.fyo.telemetry.log(Verb.Exported, report.reportName, { extention });
}

/**
 * Before a return is exported: when the GST Check finds errors in the period,
 * let the user open it to fix them, export anyway, or cancel. Returns true
 * to go on with the export.
 */
export async function confirmGstErrors(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<boolean> {
  const { getGstIssues } = await import('./gstIssues');
  const errors = (await getGstIssues(fyo, fromDate, toDate)).filter(
    (issue) => issue.level === 'Error'
  );
  if (!errors.length) {
    return true;
  }

  const lines = errors
    .slice(0, 10)
    .map((issue) =>
      issue.name ? `${issue.name}: ${issue.problem}` : issue.problem
    );
  if (errors.length > lines.length) {
    lines.push(fyo.t`and ${errors.length - lines.length} more`);
  }

  const { showDialog } = await import('src/utils/interactive');
  const { routeTo } = await import('src/utils/ui');
  const proceed = await showDialog({
    title: fyo.t`GST Check found ${errors.length} errors in this period`,
    detail: lines.join('\n'),
    type: 'warning',
    buttons: [
      {
        label: fyo.t`Open GST Check`,
        isPrimary: true,
        action: async () => {
          await routeTo('/report/GstCheck');
          return false;
        },
      },
      { label: fyo.t`Export Anyway`, action: () => true },
      { label: fyo.t`Cancel`, action: () => false, isEscape: true },
    ],
  });
  return proceed === true;
}

async function getCanExport(report: BaseGSTR) {
  const gstin = await report.fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  );
  if (gstin) {
    return true;
  }

  const { showDialog } = await import('src/utils/interactive');
  await showDialog({
    title: report.fyo.t`Cannot Export`,
    detail: report.fyo.t`Please set GSTIN in General Settings.`,
    type: 'error',
  });

  return false;
}

export async function getGstrJsonData(report: BaseGSTR): Promise<string> {
  const toDate = report.toDate!;
  const transferType = report.transferType!;
  const gstin = await report.fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  );

  const gstData: GSTData = {
    version: 'GST3.0.4',
    hash: 'hash',
    gstin: gstin as string,
    fp: DateTime.fromISO(toDate).toFormat('MMyyyy'),
  };

  if (transferType === TransferTypeEnum.B2B) {
    gstData.b2b = await generateB2bData(report);
  } else if (transferType === TransferTypeEnum.B2CL) {
    gstData.b2cl = await generateB2clData(report);
  } else if (transferType === TransferTypeEnum.B2CS) {
    gstData.b2cs = generateB2csData(await getRowsByTaxRate(report));
  }

  return JSON.stringify(gstData);
}

const gstAccounts = ['CGST', 'SGST', 'IGST'] as const;
type GstAccount = typeof gstAccounts[number];
type RateGroup = Record<GstAccount, Money> & { taxable: Money; rate: number };

// Allocate the recorded total by weight. Cumulative shares keep the rounding
// remainder in the last contributing group, including when exempt lines follow.
function allocateTotal(
  total: Money,
  weights: Money[],
  invoiceName: string
): Money[] {
  const zero = total.sub(total);
  const sum = weights.reduce((sum, weight) => sum.add(weight), zero);
  if (sum.eq(total)) {
    return weights;
  }
  if (total.isZero()) {
    return weights.map(() => zero);
  }
  if (sum.isZero()) {
    throw new Error(
      `Cannot allocate ${total.toString()} on invoice ${invoiceName}: the matching line amounts sum to zero.`
    );
  }

  let weightSoFar = zero;
  let allocated = zero;
  return weights.map((weight) => {
    weightSoFar = weightSoFar.add(weight);
    const cumulative = weightSoFar.eq(sum)
      ? total
      : total.mul(weightSoFar).div(sum).clip();
    const share = cumulative.sub(allocated);
    allocated = cumulative;
    return share;
  });
}

async function getInvoiceItems(
  report: BaseGSTR,
  invoiceName: string
): Promise<B2BItmRecord[]> {
  // Bulk-loaded with the report rows; fall back for callers outside it
  const invoice =
    report.getInvoiceDoc(invoiceName) ??
    ((await report.fyo.doc.getDoc(report.schemaName, invoiceName)) as Invoice);
  const zero = report.fyo.pesa(0);
  const byRate = new Map<number, RateGroup>();
  for (const item of invoice.items ?? []) {
    const rates = { CGST: 0, SGST: 0, IGST: 0 };
    if (item.tax) {
      const tax = await invoice.getTax(item.tax);
      for (const { account, rate } of (tax.details ?? []) as TaxDetail[]) {
        if (account === 'CGST' || account === 'SGST' || account === 'IGST') {
          rates[account] += rate;
        }
      }
    }

    const rate = rates.CGST + rates.SGST + rates.IGST;
    const group = byRate.get(rate) ?? {
      rate,
      taxable: zero,
      CGST: zero,
      SGST: zero,
      IGST: zero,
    };
    const amount = invoice.getItemTaxableAmount(item);
    group.taxable = group.taxable.add(amount);
    for (const account of gstAccounts) {
      group[account] = group[account].add(amount.percent(rates[account]));
    }
    byRate.set(rate, group);
  }

  const groups = Array.from(byRate.values());
  const bases = groups.map((group) => group.taxable);
  const discount = invoice.discountAfterTax
    ? zero
    : invoice.getInvoiceDiscountAmount();
  const discounts = allocateTotal(
    invoice.isReturn ? discount.abs().neg() : discount,
    bases,
    invoiceName
  );

  // Use the invoice currency for both the taxable values and the posted tax
  // totals. The latter can differ from tax calculated on the discounted base.
  for (const account of gstAccounts) {
    const posted = (invoice.taxes ?? []).reduce(
      (sum, tax) =>
        tax.account === account ? sum.add(tax.amount ?? zero) : sum,
      zero
    );
    const amounts = allocateTotal(
      posted,
      groups.map((group) => group[account]),
      invoiceName
    );
    groups.forEach((group, index) => {
      group[account] = amounts[index];
    });
  }

  return groups.map((group, index) => ({
    num: index + 1,
    itm_det: {
      rt: group.rate,
      txval: group.taxable.sub(discounts[index]).float,
      camt: group.CGST.float,
      samt: group.SGST.float,
      iamt: group.IGST.float,
      csamt: 0,
    },
  }));
}

export async function getGstrCsvData(report: BaseGSTR) {
  const rows = await getRowsByTaxRate(report);
  return getCsvData(report, report.getReportDataFromGSTRRows(rows));
}

export async function getRowsByTaxRate(report: BaseGSTR) {
  // A mixed invoice can contain nil-rated lines even if its summary rate is positive.
  const nilRated = report.transferType === TransferTypeEnum.NR;
  const invoiceRows = nilRated
    ? await report.getGstrRows()
    : report.gstrRows ?? [];
  const rows: GSTRRow[] = [];
  for (const row of invoiceRows) {
    const items = await getInvoiceItems(report, row.docName);
    if (!items.length) {
      rows.push(row);
      continue;
    }
    for (const { itm_det } of items) {
      rows.push({
        ...row,
        rate: itm_det.rt,
        taxVal: itm_det.txval,
        igstAmt: itm_det.iamt,
        cgstAmt: itm_det.camt,
        sgstAmt: itm_det.samt,
      });
    }
  }
  return nilRated ? report.filterGstrRows(rows) : rows;
}

/** GSTR-1's invoice type for a sale to a registered buyer. */
export function getInvoiceType(supplyType: SupplyType, untaxed: boolean) {
  if (supplyType === 'SEZ') {
    return untaxed ? 'SEWOP' : 'SEWP';
  }
  return supplyType === 'Deemed Export' ? 'DE' : 'R';
}

async function generateB2bData(report: BaseGSTR): Promise<B2BCustomer[]> {
  const b2b: B2BCustomer[] = [];

  for (const row of report.gstrRows ?? []) {
    const invRecord: B2BInvRecord = {
      inum: row.invNo,
      idt: DateTime.fromJSDate(row.invDate).toFormat('dd-MM-yyyy'),
      val: row.invAmt,
      pos: stateCodeMap[row.place],
      rchrg: row.reverseCharge,
      inv_typ: getInvoiceType(row.supplyType, !row.igstAmt),
      itms: await getInvoiceItems(report, row.docName),
    };

    const customerRecord = b2b.find((b) => b.ctin === row.gstin);
    const customer = {
      ctin: row.gstin,
      inv: [],
    } as B2BCustomer;

    if (customerRecord) {
      customerRecord.inv.push(invRecord);
    } else {
      customer.inv.push(invRecord);
      b2b.push(customer);
    }
  }

  return b2b;
}

async function generateB2clData(
  report: BaseGSTR
): Promise<B2CLStateInvoiceRecord[]> {
  const b2cl: B2CLStateInvoiceRecord[] = [];

  for (const row of report.gstrRows ?? []) {
    const items = await getInvoiceItems(report, row.docName);
    const invRecord: B2CLInvRecord = {
      inum: row.invNo,
      idt: DateTime.fromJSDate(row.invDate).toFormat('dd-MM-yyyy'),
      val: row.invAmt,
      itms: items.map(({ num, itm_det: { txval, rt, iamt, csamt } }) => ({
        num,
        itm_det: { txval, rt, iamt, csamt },
      })),
    };

    const stateRecord = b2cl.find((b) => b.pos === stateCodeMap[row.place]);
    const stateInvoiceRecord: B2CLStateInvoiceRecord = {
      pos: stateCodeMap[row.place],
      inv: [],
    };

    if (stateRecord) {
      stateRecord.inv.push(invRecord);
    } else {
      stateInvoiceRecord.inv.push(invRecord);
      b2cl.push(stateInvoiceRecord);
    }
  }

  return b2cl;
}

function generateB2csData(rows: GSTRRow[]): B2CSInvRecord[] {
  const b2cs: B2CSInvRecord[] = [];

  for (const row of rows) {
    const invRecord: B2CSInvRecord = {
      sply_ty: row.inState ? 'INTRA' : 'INTER',
      pos: stateCodeMap[row.place],
      typ: 'OE',
      txval: row.taxVal,
      rt: row.rate,
      iamt: row.igstAmt ?? 0,
      camt: row.cgstAmt ?? 0,
      samt: row.sgstAmt ?? 0,
      csamt: 0,
    };

    b2cs.push(invRecord);
  }

  return b2cs;
}
