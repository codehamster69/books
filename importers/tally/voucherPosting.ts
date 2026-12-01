import type { Fyo } from 'fyo';
import type { DocValueMap } from 'fyo/core/types';
import { DateTime } from 'luxon';
import type { Payment } from 'models/baseModels/Payment/Payment';
import type { PurchaseInvoice } from 'models/baseModels/PurchaseInvoice/PurchaseInvoice';
import type { SalesInvoice } from 'models/baseModels/SalesInvoice/SalesInvoice';
import type { Money } from 'pesa';
import type { TallyVoucher } from './vouchers';

type InvoiceType = 'SalesInvoice' | 'PurchaseInvoice';
type FindInvoice = (
  type: InvoiceType,
  party: string,
  bill: string
) => Promise<string | undefined>;
type Candidate = SalesInvoice | PurchaseInvoice | Payment;
type CandidateResult = { doc?: Candidate; reason?: string };
export type PostingRow = { account: string; debit: Money; credit: Money };

function totalsByAccount(fyo: Fyo, rows: PostingRow[]) {
  const balances = new Map<string, PostingRow>();
  for (const row of rows) {
    const total = balances.get(row.account) ?? {
      account: row.account,
      debit: fyo.pesa(0),
      credit: fyo.pesa(0),
    };
    total.debit = total.debit.add(row.debit);
    total.credit = total.credit.add(row.credit);
    balances.set(row.account, total);
  }
  return balances;
}

export async function postingDifference(doc: Candidate, rows: PostingRow[]) {
  const zero = doc.fyo.pesa(0);
  const expected = totalsByAccount(doc.fyo, rows);
  const posting = await doc.getPosting();
  const actual = totalsByAccount(
    doc.fyo,
    posting.entries.map((entry) => ({
      account: entry.account!,
      debit: entry.debit!,
      credit: entry.credit!,
    }))
  );
  const differences = [];
  for (const name of new Set([...expected.keys(), ...actual.keys()])) {
    const debit = expected.get(name)?.debit ?? zero;
    const credit = expected.get(name)?.credit ?? zero;
    const postedDebit = actual.get(name)?.debit ?? zero;
    const postedCredit = actual.get(name)?.credit ?? zero;
    if (!debit.eq(postedDebit) || !credit.eq(postedCredit)) {
      differences.push(
        `${name} (Tally Dr ${debit.store}, Cr ${credit.store}; Ledra Dr ${postedDebit.store}, Cr ${postedCredit.store})`
      );
    }
  }
  return differences.length
    ? `Posting differs on ${differences.join(', ')}`
    : undefined;
}

// The invoice accepts one tax template per item. Match a uniform GST rate
// against Tally's taxable value, then let getPosting verify every tax account.
async function gstTemplate(fyo: Fyo, voucher: TallyVoucher) {
  const gst = voucher.ledgerEntries.filter(({ ledgerName }) =>
    /[ics]gst/i.test(ledgerName)
  );
  if (!gst.length) return '';
  const total = gst
    .reduce((sum, line) => sum.add(fyo.pesa(line.amount)), fyo.pesa(0))
    .abs();
  const base = voucher.inventoryEntries
    .reduce((sum, item) => sum.add(fyo.pesa(item.amount)), fyo.pesa(0))
    .abs();
  const prefix = gst.some(({ ledgerName }) => /igst/i.test(ledgerName))
    ? 'IGST-'
    : 'GST-';
  const templates = await fyo.db.getAll('Tax', {
    fields: ['name'],
    filters: { name: ['like', prefix + '%'] },
  });
  return templates
    .map(({ name }) => String(name))
    .find((name) => {
      const rate = name.slice(prefix.length);
      return /^\d+(\.\d+)?$/.test(rate) && base.mul(rate).eq(total.mul(100));
    });
}

async function invoiceCandidate(
  fyo: Fyo,
  voucher: TallyVoucher,
  mapping: Record<string, string>,
  findInvoice: FindInvoice,
  data: DocValueMap,
  party: string,
  account: string
): Promise<CandidateResult> {
  if (!voucher.inventoryEntries.length)
    return { reason: 'Accounting-mode voucher without inventory' };
  const isReturn = ['Credit Note', 'Debit Note'].includes(voucher.baseType);
  const type: InvoiceType = ['Sales', 'Credit Note'].includes(voucher.baseType)
    ? 'SalesInvoice'
    : 'PurchaseInvoice';
  let returnAgainst: string | undefined;
  if (isReturn) {
    const bills = voucher.ledgerEntries
      .filter((line) => mapping[line.ledgerName] === account)
      .flatMap((line) => line.billAllocations)
      .filter((bill) => /^agst ref$/i.test(bill.billType));
    const names = [...new Set(bills.map((bill) => bill.name))];
    if (names.length === 1)
      returnAgainst = await findInvoice(type, party, names[0]);
    if (!returnAgainst)
      return { reason: 'Return requires one matching invoice bill reference' };
  }

  const tax = await gstTemplate(fyo, voucher);
  if (tax === undefined)
    return { reason: 'No GST template matches the GST ledger amounts' };
  const items = [];
  for (const entry of voucher.inventoryEntries) {
    const { stockItemName, accountingAllocations, rate, quantity, discount } =
      entry;
    if (
      !rate ||
      !quantity ||
      !Number.isFinite(Number(quantity)) ||
      !Number.isFinite(Number(discount)) ||
      accountingAllocations.length !== 1 ||
      !(await fyo.db.exists('Item', stockItemName))
    ) {
      return {
        reason: `Cannot map inventory quantity, rate, item or account for "${stockItemName}"`,
      };
    }
    const unit = (await fyo.getValue('Item', stockItemName, 'unit')) as string;
    if (
      [entry.unit, entry.rateUnit].some((source) => source && source !== unit)
    ) {
      return {
        reason: `Inventory unit differs from the stock unit for "${stockItemName}"`,
      };
    }
    const qty = Math.abs(Number(quantity)) * (isReturn ? -1 : 1);
    items.push({
      item: stockItemName,
      account: mapping[accountingAllocations[0].ledgerName],
      quantity: qty,
      transferQuantity: qty,
      unit,
      transferUnit: unit,
      rate: fyo.pesa(rate),
      itemDiscountPercent: Number(discount),
      tax,
    });
  }

  const doc = fyo.doc.getNewDoc(
    type,
    {
      ...data,
      party,
      account,
      items,
      returnAgainst,
      // Native return postings reverse signed quantities in after-tax mode.
      discountAfterTax: isReturn,
      makeAutoPayment: false,
      makeAutoStockTransfer: false,
    },
    false
  ) as SalesInvoice | PurchaseInvoice;
  await doc.runFormulas();
  if (doc.loyaltyProgram || doc.pricingRuleDetail?.length) {
    return {
      reason:
        'Party loyalty or pricing rules would change this imported invoice',
    };
  }
  return { doc };
}

async function paymentCandidate(
  fyo: Fyo,
  voucher: TallyVoucher,
  mapping: Record<string, string>,
  findInvoice: FindInvoice,
  data: DocValueMap,
  party: string,
  account: string
): Promise<CandidateResult> {
  const receive = voucher.baseType === 'Receipt';
  const [bank] = voucher.ledgerEntries.filter(
    (line) => mapping[line.ledgerName] !== account
  );
  if (!bank) return { reason: 'No bank or cash ledger' };
  const bankAccount = mapping[bank.ledgerName];
  const methodType = await fyo.getValue('Account', bankAccount, 'accountType');
  if (methodType !== 'Bank' && methodType !== 'Cash')
    return { reason: 'Counterparty account is not bank or cash' };
  const [method] = await fyo.db.getAll('PaymentMethod', {
    fields: ['name'],
    filters: { type: methodType },
    orderBy: 'name',
    order: 'asc',
    limit: 1,
  });
  if (!method) return { reason: `Missing ${methodType} payment method` };
  const amount = fyo.pesa(bank.amount).abs();
  const referenceType = receive ? 'SalesInvoice' : 'PurchaseInvoice';
  const allocations = new Map<string, Money>();
  for (const line of voucher.ledgerEntries.filter(
    (line) => mapping[line.ledgerName] === account
  )) {
    for (const bill of line.billAllocations) {
      if (!/^agst ref$/i.test(bill.billType)) continue;
      const name = await findInvoice(referenceType, party, bill.name);
      if (name)
        allocations.set(
          name,
          (allocations.get(name) ?? fyo.pesa(0)).add(
            fyo.pesa(bill.amount).abs()
          )
        );
    }
  }
  let outstanding = fyo.pesa(0);
  const references = [];
  for (const [referenceName, allocated] of allocations) {
    const left = (
      (await fyo.getValue(
        referenceType,
        referenceName,
        'outstandingAmount'
      )) as Money
    ).abs();
    if (allocated.gt(left))
      return {
        reason: `Allocation exceeds outstanding balance on ${referenceName}`,
      };
    outstanding = outstanding.add(left);
    references.push({ referenceType, referenceName, amount: allocated });
  }
  if (
    references.length &&
    !fyo.singles.AccountingSettings?.enablePartialPayment &&
    amount.lt(outstanding)
  ) {
    return { reason: 'Partial payments are disabled for this company' };
  }
  const doc = fyo.doc.getNewDoc(
    'Payment',
    {
      ...data,
      party,
      paymentType: receive ? 'Receive' : 'Pay',
      paymentMethod: method.name,
      clearanceDate: data.date,
      // Payment.getPosting() always credits account and debits paymentAccount.
      account: receive ? account : bankAccount,
      paymentAccount: receive ? bankAccount : account,
      for: references,
      amount,
      writeoff: fyo.pesa(0),
    },
    false
  ) as Payment;
  doc.totalAmount = outstanding;
  await doc.runFormulas();
  if (doc.paymentType !== (receive ? 'Receive' : 'Pay')) {
    return { reason: 'Party role is incompatible with this payment direction' };
  }
  return { doc };
}

export async function buildVoucherCandidate(
  fyo: Fyo,
  voucher: TallyVoucher,
  mapping: Record<string, string>,
  findInvoice: FindInvoice,
  referenceData: DocValueMap
): Promise<CandidateResult> {
  const isPayment = ['Receipt', 'Payment'].includes(voucher.baseType);
  if (
    !isPayment &&
    !['Sales', 'Purchase', 'Credit Note', 'Debit Note'].includes(
      voucher.baseType
    )
  )
    return {};
  const names = voucher.partyLedgerName
    ? [voucher.partyLedgerName]
    : isPayment
    ? voucher.ledgerEntries.map((line) => line.ledgerName)
    : [];
  for (const name of names) {
    const account = mapping[name];
    if (!account) continue;
    const accountType = await fyo.getValue('Account', account, 'accountType');
    if (accountType !== 'Receivable' && accountType !== 'Payable') continue;
    const parties = await fyo.db.getAll('Party', {
      fields: ['name'],
      filters: { defaultAccount: account },
    });
    let party = parties.find((p) => p.name === name)?.name;
    if (!party && parties.length === 1) party = parties[0].name;
    if (typeof party !== 'string')
      return { reason: `No unique party for "${name}"` };
    const data = {
      ...referenceData,
      date: DateTime.fromISO(voucher.date).toJSDate(),
    };
    return isPayment
      ? await paymentCandidate(
          fyo,
          voucher,
          mapping,
          findInvoice,
          data,
          party,
          account
        )
      : await invoiceCandidate(
          fyo,
          voucher,
          mapping,
          findInvoice,
          data,
          party,
          account
        );
  }
  return { reason: 'No mapped debtor or creditor party' };
}
