import { Action } from 'fyo/model/types';
import { Verb } from 'fyo/telemetry/types';
import { DateTime } from 'luxon';
import { Invoice, TaxDetail } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { codeStateMap } from 'regional/in';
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

  return exportExtention.map((ext) => ({
    group: `Export`,
    label: ext.toUpperCase(),
    type: 'primary',
    action: async () => {
      await exportReport(ext, report);
    },
  }));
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

async function getInvoiceItems(
  report: BaseGSTR,
  invoiceName: string,
  inCompanyCurrency = true
) {
  const invoice = (await report.fyo.doc.getDoc(
    report.schemaName,
    invoiceName
  )) as Invoice;
  const items: B2BItmRecord[] = [];
  for (const [index, item] of (invoice.items ?? []).entries()) {
    const rates = { CGST: 0, SGST: 0, IGST: 0 };
    if (item.tax) {
      const tax = await invoice.getTax(item.tax);
      for (const { account, rate } of (tax.details ?? []) as TaxDetail[]) {
        if (account === 'CGST' || account === 'SGST' || account === 'IGST') {
          rates[account] += rate;
        }
      }
    }

    const amount = (item.amount ?? report.fyo.pesa(0)).mul(
      inCompanyCurrency ? invoice.exchangeRate ?? 1 : 1
    );
    items.push({
      num: index + 1,
      itm_det: {
        txval: amount.float,
        rt: rates.CGST + rates.SGST + rates.IGST,
        csamt: 0,
        camt: amount.percent(rates.CGST).float,
        samt: amount.percent(rates.SGST).float,
        iamt: amount.percent(rates.IGST).float,
      },
    });
  }

  return items;
}

export async function getGstrCsvData(report: BaseGSTR) {
  const rows = await getRowsByTaxRate(report);
  return getCsvData(report, report.getReportDataFromGSTRRows(rows));
}

async function getRowsByTaxRate(report: BaseGSTR) {
  // A mixed invoice can contain nil-rated lines even if its summary rate is positive.
  const nilRated = report.transferType === TransferTypeEnum.NR;
  const invoiceRows = nilRated
    ? await report.getGstrRows()
    : report.gstrRows ?? [];
  const rows: GSTRRow[] = [];
  const add = (total: number | undefined, amount: number) =>
    report.fyo.pesa(total ?? 0).add(amount).float;

  for (const row of invoiceRows) {
    const items = await getInvoiceItems(report, row.invNo, false);
    const rate = items[0]?.itm_det.rt ?? 0;
    if (items.every(({ itm_det }) => itm_det.rt === rate)) {
      rows.push({ ...row, rate });
      continue;
    }

    const byRate = new Map<number, GSTRRow>();
    for (const { itm_det } of items) {
      let group = byRate.get(itm_det.rt);
      if (!group) {
        group = {
          ...row,
          rate: itm_det.rt,
          taxVal: 0,
          igstAmt: 0,
          cgstAmt: 0,
          sgstAmt: 0,
        };
        byRate.set(group.rate, group);
      }
      group.taxVal = add(group.taxVal, itm_det.txval);
      group.igstAmt = add(group.igstAmt, itm_det.iamt);
      group.cgstAmt = add(group.cgstAmt, itm_det.camt);
      group.sgstAmt = add(group.sgstAmt, itm_det.samt);
    }
    rows.push(...byRate.values());
  }
  return nilRated ? report.filterGstrRows(rows) : rows;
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
      inv_typ: 'R',
      itms: await getInvoiceItems(report, row.invNo),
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
    const items = await getInvoiceItems(report, row.invNo);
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
