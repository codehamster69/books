/**
 * Generating IRNs and e-way bills live through the user's own e-invoice API
 * access (see main/irpApi.ts). Each answer is attached to its invoice with
 * the same checks as an imported portal response, so a live IRN and an
 * uploaded one end up the same: an EInvoiceRecord, printed on the bill.
 *
 * The offline JSON files stay the default; this is only used once the user
 * has added API settings.
 */
import type { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import type {
  EwbByIrnRequest,
  IrnDetails,
  IrpAction,
  IrpResult as ApiResult,
} from '../../../main/irpApi';
import type { EDocument } from './eDocuments';
import { buildEinvoice } from './einvoiceJson';
import type { Transport } from './ewaybillJson';
import {
  getEInvoiceRecord,
  getRecordSchema,
  importIrpResults,
} from './irpResponse';
import type { IrpImportSummary } from './irpResponse';

/** Sends one request with the company's API settings. */
export type IrpCaller = (request: IrpAction) => Promise<ApiResult<unknown>>;

/** Reasons the IRP accepts for cancelling an IRN. */
export const IRN_CANCEL_REASONS = [
  { value: '1', label: 'Duplicate' },
  { value: '2', label: 'Data entry mistake' },
  { value: '3', label: 'Order cancelled' },
  { value: '4', label: 'Others' },
] as const;

const text = (value: unknown) =>
  value === null || value === undefined ? '' : String(value).trim();

/** The invoice JSON as sent: without fields left undefined. */
export function einvoicePayload(doc: EDocument) {
  return JSON.parse(JSON.stringify(buildEinvoice(doc))) as Record<
    string,
    unknown
  >;
}

export async function generateIrnsOnline(
  fyo: Fyo,
  docs: EDocument[],
  call: IrpCaller
): Promise<IrpImportSummary> {
  const summary: IrpImportSummary = { attached: [], skipped: [] };
  for (const doc of docs) {
    const existing = await getEInvoiceRecord(fyo, doc.name, doc.schemaName);
    if (existing?.irn && existing.irnStatus !== 'CNL') {
      summary.skipped.push({ docNo: doc.name, reason: 'already has an IRN' });
      continue;
    }

    const res = await call({
      action: 'generateIrn',
      invoice: einvoicePayload(doc),
    });
    if (!res.ok) {
      summary.skipped.push({ docNo: doc.name, reason: res.error });
      continue;
    }

    const data = res.data as IrnDetails;
    const result = await importIrpResults(
      fyo,
      [
        {
          docNo: doc.name,
          irn: text(data.Irn),
          ackNo: text(data.AckNo),
          ackDate: text(data.AckDt),
          signedQrCode: text(data.SignedQRCode),
          ewbNo: text(data.EwbNo),
          ewbDate: text(data.EwbDt),
          ewbValidTill: text(data.EwbValidTill),
          status: 'ACT',
          error: '',
          sellerGstin: '',
          totalValue: null,
        },
      ],
      doc.schemaName
    );
    summary.attached.push(...result.attached);
    summary.skipped.push(...result.skipped);
  }
  return summary;
}

/** The e-way bill request for an invoice that has an IRN. */
export function ewbRequest(irn: string, transport: Transport): EwbByIrnRequest {
  const vehicle = transport.vehicleNo?.replace(/[\s-]/g, '').toUpperCase();
  return {
    Irn: irn,
    Distance: transport.distanceKm,
    TransMode: String(transport.mode),
    TransId: transport.transporterId?.trim().toUpperCase() || undefined,
    TransName: transport.transporterName?.trim() || undefined,
    TransDocNo: transport.transportDocNo?.trim() || undefined,
    TransDocDt: transport.transportDocDate
      ? DateTime.fromISO(transport.transportDocDate).toFormat('dd/MM/yyyy')
      : undefined,
    VehNo: vehicle || undefined,
    VehType: vehicle ? 'R' : undefined,
  };
}

async function updateRecord(
  fyo: Fyo,
  invoice: string,
  values: Record<string, string>,
  schemaName: string = ModelNameEnum.SalesInvoice
) {
  const record = await fyo.doc.getDoc(getRecordSchema(schemaName), invoice);
  for (const [key, value] of Object.entries(values)) {
    await record.set(key, value);
  }
  await record.sync();
}

/** E-way bills for invoices that already have an active IRN. */
export async function generateEwbsOnline(
  fyo: Fyo,
  invoices: string[],
  transport: Transport,
  call: IrpCaller
): Promise<IrpImportSummary> {
  const summary: IrpImportSummary = { attached: [], skipped: [] };
  if (transport.mode === 6) {
    // The e-invoice API still takes modes 1 to 4 only.
    summary.skipped = invoices.map((docNo) => ({
      docNo,
      reason: 'Metro Rail works only with the e-way bill file for now',
    }));
    return summary;
  }
  for (const invoice of invoices) {
    const record = await getEInvoiceRecord(fyo, invoice);
    if (!record?.irn || record.irnStatus === 'CNL') {
      summary.skipped.push({
        docNo: invoice,
        reason: 'generate the IRN first (or use the e-way bill file)',
      });
      continue;
    }
    if (record.ewbNo) {
      summary.skipped.push({
        docNo: invoice,
        reason: `already has e-way bill ${record.ewbNo}`,
      });
      continue;
    }
    const res = await call({
      action: 'generateEwb',
      details: ewbRequest(record.irn, transport),
    });
    if (!res.ok) {
      summary.skipped.push({ docNo: invoice, reason: res.error });
      continue;
    }
    const data = res.data as Record<string, unknown>;
    await updateRecord(fyo, invoice, {
      ewbNo: text(data.EwbNo),
      ewbDate: text(data.EwbDt),
      ewbValidTill: text(data.EwbValidTill),
    });
    summary.attached.push(invoice);
  }
  return summary;
}

/**
 * Cancels an invoice's IRN on the IRP (allowed within 24 hours of it being
 * generated). The invoice itself stays posted: cancel it in the books too.
 */
export async function cancelIrnOnline(
  fyo: Fyo,
  invoice: string,
  reason: string,
  remark: string,
  call: IrpCaller,
  schemaName: string = ModelNameEnum.SalesInvoice
): Promise<{ ok: true } | { ok: false; error: string }> {
  const record = await getEInvoiceRecord(fyo, invoice, schemaName);
  if (!record?.irn) {
    return { ok: false, error: 'This invoice has no IRN' };
  }
  if (record.irnStatus === 'CNL') {
    return { ok: true };
  }
  const res = await call({
    action: 'cancelIrn',
    irn: record.irn,
    reason,
    remark: remark.trim().slice(0, 100) || 'Cancelled',
  });
  if (!res.ok) {
    return { ok: false, error: res.error };
  }
  await updateRecord(fyo, invoice, { irnStatus: 'CNL' }, schemaName);
  return { ok: true };
}
