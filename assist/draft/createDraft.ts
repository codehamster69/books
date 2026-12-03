/**
 * Saves what voice entry or bill scanning understood as an unsubmitted
 * (draft) voucher. Nothing is posted to the ledger here: the user opens
 * the draft in the normal form, checks it and submits it.
 */
import type { Fyo } from 'fyo';
import type { DocValue, DocValueMap } from 'fyo/core/types';
import type { Doc } from 'fyo/model/doc';
import { gstinStateCode, isValidGstin } from '../common/gstin';
import type { VoiceContext, VoiceDraft } from '../voice/parseCommand';

export type InvoiceSchema = 'SalesInvoice' | 'PurchaseInvoice';

export interface DraftLineInput {
  item: string;
  qty: number;
  rate: number;
  /** GST rate in percent; null keeps the item's own tax template. */
  taxRate?: number | null;
  description?: string;
}

export interface InvoiceDraftInput {
  schemaName: InvoiceSchema;
  party: string;
  date: string;
  lines: DraftLineInput[];
  /** null decides from the GSTINs of the company and the party. */
  interState?: boolean | null;
  ratesIncludeTax?: boolean;
  /** Supplier's own bill number and date, for purchases. */
  billNo?: string;
  billDate?: string;
  /** Free text kept on the voucher, e.g. the IRN of an e-invoice. */
  note?: string;
}

export interface DraftResult {
  doc: Doc;
  warnings: string[];
}

export async function loadVoiceContext(
  fyo: Fyo,
  today: string
): Promise<VoiceContext> {
  const parties = (await fyo.db.getAllRaw('Party', {
    fields: ['name', 'role'],
  })) as { name: string; role: string }[];
  const items = (await fyo.db.getAllRaw('Item', {
    fields: ['name', 'unit', 'rate'],
  })) as { name: string; unit: string; rate: unknown }[];
  return {
    today,
    parties,
    items: items.map((i) => ({
      name: i.name,
      unit: i.unit ?? undefined,
      rate:
        i.rate === null || i.rate === undefined
          ? undefined
          : Number(i.rate) || undefined,
    })),
  };
}

export async function findPartyByGstin(
  fyo: Fyo,
  gstin: string
): Promise<string | null> {
  if (!fyo.schemaMap.Party?.fields.some((f) => f.fieldname === 'gstin')) {
    return null;
  }
  const rows = (await fyo.db.getAllRaw('Party', {
    fields: ['name'],
    filters: { gstin: gstin.toUpperCase() },
    limit: 1,
  })) as { name: string }[];
  return rows[0]?.name ?? null;
}

export async function createParty(
  fyo: Fyo,
  values: { name: string; gstin?: string; role: 'Customer' | 'Supplier' }
): Promise<string> {
  const data: DocValueMap = { name: values.name, role: values.role };
  if (values.gstin && isValidGstin(values.gstin)) {
    data.gstType = 'Registered Regular';
    data.gstin = values.gstin.toUpperCase();
  }
  const doc = fyo.doc.getNewDoc('Party', data);
  await doc.sync();
  return doc.name!;
}

export async function createItem(
  fyo: Fyo,
  values: {
    name: string;
    rate?: number;
    unit?: string;
    hsnCode?: string;
    for: 'Sales' | 'Purchases' | 'Both';
  }
): Promise<string> {
  const data: DocValueMap = {
    name: values.name,
    for: values.for,
    itemType: 'Product',
  };
  if (values.rate) {
    data.rate = fyo.pesa(values.rate);
  }
  if (values.unit && (await fyo.db.exists('UOM', values.unit))) {
    data.unit = values.unit;
  }
  const hsnField = fyo.schemaMap.Item?.fields.find(
    (f) => f.fieldname === 'hsnCode'
  );
  if (values.hsnCode && hsnField) {
    // Text field on current schemas (keeps leading zeros); older ones used Int
    data.hsnCode =
      hsnField.fieldtype === 'Int'
        ? Number(values.hsnCode) || values.hsnCode
        : String(values.hsnCode);
  }
  const doc = fyo.doc.getNewDoc('Item', data);
  await doc.sync();
  return doc.name!;
}

async function isInterState(
  fyo: Fyo,
  party: string,
  given: boolean | null | undefined
): Promise<boolean> {
  if (typeof given === 'boolean') {
    return given;
  }
  const own =
    (fyo.singles.AccountingSettings?.gstin as string | undefined) ?? '';
  const partyGstin = fyo.schemaMap.Party?.fields.some(
    (f) => f.fieldname === 'gstin'
  )
    ? ((await fyo.getValue('Party', party, 'gstin')) as string | undefined) ??
      ''
    : '';
  if (isValidGstin(own) && isValidGstin(partyGstin)) {
    return gstinStateCode(own) !== gstinStateCode(partyGstin);
  }
  return false;
}

/** The tax template Ledra's Indian setup creates for a rate, if present. */
export async function taxTemplateFor(
  fyo: Fyo,
  rate: number,
  interState: boolean
): Promise<string | null> {
  const names =
    rate === 0
      ? interState
        ? ['IGST-0', 'Exempt-IGST-0']
        : ['GST-0', 'Exempt-GST-0']
      : [`${interState ? 'IGST' : 'GST'}-${rate}`];
  for (const name of names) {
    if (await fyo.db.exists('Tax', name)) {
      return name;
    }
  }
  return null;
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export async function createInvoiceDraft(
  fyo: Fyo,
  input: InvoiceDraftInput
): Promise<DraftResult> {
  const warnings: string[] = [];
  const interState = await isInterState(fyo, input.party, input.interState);

  const items: DocValueMap[] = [];
  for (const line of input.lines) {
    const row: DocValueMap = {
      item: line.item,
      quantity: line.qty,
      transferQuantity: line.qty,
    };
    let rate = line.rate;
    if (line.taxRate !== null && line.taxRate !== undefined) {
      const tax = await taxTemplateFor(fyo, line.taxRate, interState);
      if (tax) {
        row.tax = tax;
      } else {
        warnings.push(
          `No tax template for ${line.taxRate}% ${
            interState ? 'IGST' : 'GST'
          }; the item's own tax was kept.`
        );
      }
      if (input.ratesIncludeTax && line.taxRate > 0) {
        rate = round2(rate / (1 + line.taxRate / 100));
      }
    }
    if (line.description) {
      row.description = line.description;
    }
    row.rate = fyo.pesa(rate);
    items.push(row);
  }

  const data: DocValueMap = {
    party: input.party,
    date: input.date,
  };
  const fields = fyo.schemaMap[input.schemaName]?.fields ?? [];
  const hasField = (name: string) => fields.some((f) => f.fieldname === name);
  const notes: string[] = [];
  if (input.billNo) {
    if (hasField('billNo')) {
      data.billNo = input.billNo;
    } else {
      notes.push(`Supplier invoice no: ${input.billNo}`);
    }
  }
  if (input.billDate) {
    if (hasField('billDate')) {
      data.billDate = input.billDate;
    } else {
      notes.push(`Supplier invoice date: ${input.billDate}`);
    }
  }
  if (input.note) {
    notes.push(input.note);
  }
  if (notes.length) {
    data.terms = notes.join('\n');
  }

  const doc = fyo.doc.getNewDoc(input.schemaName, data);
  // Rows are set after the party so the party-dependent formulas
  // (price list, accounts) have run before item formulas.
  for (const row of items) {
    const rate = row.rate as DocValue;
    await doc.append('items', row);
    const child = (doc.items as Doc[])[(doc.items as Doc[]).length - 1];
    // The item's default rate formula must not overwrite a spoken rate.
    await child.set('rate', rate);
  }
  await doc.runFormulas();
  await doc.sync();
  return { doc, warnings };
}

export interface PaymentDraftInput {
  paymentType: 'Receive' | 'Pay';
  party: string;
  amount: number;
  date: string;
  mode: 'Cash' | 'Bank';
}

export async function createPaymentDraft(
  fyo: Fyo,
  input: PaymentDraftInput
): Promise<DraftResult> {
  const warnings: string[] = [];
  const methods = (await fyo.db.getAllRaw('PaymentMethod', {
    fields: ['name', 'type'],
  })) as { name: string; type: string }[];
  const method =
    methods.find((m) => m.type === input.mode) ??
    methods.find((m) => m.type === 'Cash');
  if (method && method.type !== input.mode) {
    warnings.push(
      `No ${input.mode} payment method exists; ${method.name} was used.`
    );
  }
  const doc = fyo.doc.getNewDoc('Payment', {
    party: input.party,
    paymentType: input.paymentType,
    date: input.date,
    paymentMethod: method?.name,
    amount: fyo.pesa(input.amount),
  });
  await doc.runFormulas();
  await doc.sync();
  if (method?.type === 'Bank') {
    warnings.push(
      'Add the reference number and clearance date before submitting.'
    );
  }
  return { doc, warnings };
}

/** Maps a confirmed voice draft to the input for createInvoiceDraft. */
export function voiceDraftToInvoiceInput(
  draft: VoiceDraft
): InvoiceDraftInput | null {
  if (
    (draft.type !== 'SalesInvoice' && draft.type !== 'PurchaseInvoice') ||
    !draft.party.name
  ) {
    return null;
  }
  const lines: DraftLineInput[] = [];
  for (const line of draft.lines) {
    if (!line.item || line.rate === null) {
      return null;
    }
    lines.push({
      item: line.item,
      qty: line.qty,
      rate: line.rate,
      taxRate: draft.taxRate,
    });
  }
  return {
    schemaName: draft.type,
    party: draft.party.name,
    date: draft.date,
    lines,
    interState: draft.interState,
    ratesIncludeTax: draft.ratesIncludeTax,
  };
}
