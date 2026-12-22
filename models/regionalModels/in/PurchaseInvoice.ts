import { t } from 'fyo';
import { FormulaMap, HiddenMap, ListsMap } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { ChangeArg } from 'fyo/model/types';
import {
  applyGstType,
  getGstTaxFor,
  getPartyState,
  isInterState,
  setPlaceOfSupply,
} from 'regional/in/gstPlace';
import { getPartyGst } from 'regional/in/gstSupply';
import type { ItcHeads } from 'regional/in/itc';
import { getRcmAccount } from 'regional/in/rcm';
import { DateTime } from 'luxon';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { PurchaseInvoice as BasePurchaseInvoice } from 'models/baseModels/PurchaseInvoice/PurchaseInvoice';
import { PurchaseInvoiceItem } from './PurchaseInvoiceItem';
import { Payment } from 'models/baseModels/Payment/Payment';
import { ModelNameEnum } from 'models/types';
import { codeStateMap } from 'regional/in';
import { Money } from 'pesa';
import { getReturnCostKey } from 'reports/inventory/helpers';
import {
  computeTds,
  getFinancialYearStart,
  getPanFromGstin,
  getTdsSection,
  getTdsSectionOptions,
  TdsResult,
} from 'regional/in/tds-rules';

/** Payment method of the entries that settle the TDS part of a bill. */
export const TDS_PAYMENT_METHOD = 'TDS';

/**
 * A purchase bill that deducts TDS when its supplier has a TDS section. The
 * tax is deducted when the bill is booked (the credit comes before payment):
 * on submit a TDS entry debits the supplier and credits the TDS payable
 * account, settling that part of the bill, so the supplier is owed the rest.
 */
export class PurchaseInvoice extends BasePurchaseInvoice {
  tdsSection?: string;
  tdsBillValue?: Money;
  tdsBase?: Money;
  tdsRate?: number;
  tdsAmount?: Money;

  get dateString(): string {
    const date = this.date as Date | string | undefined;
    if (!date) {
      return DateTime.local().toISODate();
    }
    return date instanceof Date
      ? DateTime.fromJSDate(date).toISODate()
      : String(date).slice(0, 10);
  }

  /** Value before GST, after discounts, in company currency. */
  getTdsBillValue(): Money {
    let value = this.fyo.pesa(0);
    for (const item of this.items ?? []) {
      value = value.add(this.getItemTaxableAmount(item));
    }
    if (!this.discountAfterTax) {
      value = value.sub(this.getInvoiceDiscountAmount());
    }
    return value.mul(this.exchangeRate ?? 1);
  }

  async getPayeePan(): Promise<string> {
    if (!this.party) {
      return '';
    }
    const [row] = await this.fyo.db.getAllRaw(ModelNameEnum.Party, {
      fields: ['pan', 'gstin'],
      filters: { name: this.party },
    });
    const pan = String(row?.pan ?? '')
      .trim()
      .toUpperCase();
    return pan || getPanFromGstin(String(row?.gstin ?? ''));
  }

  /** TDS for this bill from the section, the supplier's PAN and the year. */
  async getTds(): Promise<TdsResult & { billValue: Money }> {
    const billValue = this.getTdsBillValue();
    const none = { rate: 0, taxedBase: 0, amount: 0, billValue };
    const date = this.dateString;
    const section = this.tdsSection
      ? getTdsSection(this.tdsSection, date)
      : undefined;
    // Returns reverse nothing here, and tax on payments to non-residents
    // (bills in another currency) is a different section, not supported.
    if (!section || this.isReturn || (this.exchangeRate ?? 1) !== 1) {
      return none;
    }

    const prior = await this.fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
      fields: ['name', 'tdsBillValue', 'tdsAmount', 'returnAgainst'],
      filters: {
        party: this.party!,
        tdsSection: this.tdsSection!,
        submitted: true,
        cancelled: false,
        // Dates are stored with a time, so bound by the next day.
        date: [
          '>=',
          getFinancialYearStart(date),
          '<',
          DateTime.fromISO(date).plus({ days: 1 }).toISODate(),
        ],
      },
    });
    let priorBase = this.fyo.pesa(0);
    let priorUntaxedBase = this.fyo.pesa(0);
    for (const row of prior) {
      if (row.name === this.name || row.returnAgainst) {
        continue;
      }
      const value = this.fyo.pesa((row.tdsBillValue as string) || 0);
      priorBase = priorBase.add(value);
      if (this.fyo.pesa((row.tdsAmount as string) || 0).isZero()) {
        priorUntaxedBase = priorUntaxedBase.add(value);
      }
    }

    const result = computeTds({
      section,
      base: billValue.float,
      pan: await this.getPayeePan(),
      priorBase: priorBase.float,
      priorUntaxedBase: priorUntaxedBase.float,
    });
    return { ...result, billValue };
  }

  async setTds() {
    const { rate, taxedBase, amount, billValue } = await this.getTds();
    const hasSection = !!this.tdsSection;
    await this.setMultiple({
      tdsBillValue: hasSection ? billValue : this.fyo.pesa(0),
      tdsBase: this.fyo.pesa(taxedBase),
      tdsRate: rate,
      tdsAmount: this.fyo.pesa(amount),
    });
  }

  async beforeSubmit(): Promise<void> {
    await super.beforeSubmit();
    await this.setTds();
    const amount = this.tdsAmount ?? this.fyo.pesa(0);
    if (
      amount.isPositive() &&
      amount.gt(this.baseGrandTotal ?? this.fyo.pesa(0))
    ) {
      throw new ValidationError(
        t`TDS of ${this.fyo.format(
          amount,
          'Currency'
        )} is more than the bill total.`
      );
    }
    if (amount.isPositive()) {
      await this.getTdsAccount();
    }
  }

  async getTdsAccount(): Promise<string> {
    const account =
      (this.fyo.singles.AccountingSettings?.tdsAccount as string | undefined) ||
      'TDS';
    if (!(await this.fyo.db.exists(ModelNameEnum.Account, account))) {
      throw new ValidationError(
        t`TDS payable account ${account} does not exist. Set it in Settings.`
      );
    }
    return account;
  }

  async postWithholding(): Promise<void> {
    const amount = this.tdsAmount ?? this.fyo.pesa(0);
    if (this.isReturn || !amount.isPositive()) {
      return;
    }

    if (
      !(await this.fyo.db.exists(
        ModelNameEnum.PaymentMethod,
        TDS_PAYMENT_METHOD
      ))
    ) {
      await this.fyo.doc
        .getNewDoc(ModelNameEnum.PaymentMethod, {
          name: TDS_PAYMENT_METHOD,
          type: 'Cash',
        })
        .sync();
    }

    const payment = this.fyo.doc.getNewDoc(ModelNameEnum.Payment, {
      party: this.party,
      date: this.date,
      paymentType: 'Pay',
      paymentMethod: TDS_PAYMENT_METHOD,
      account: await this.getTdsAccount(),
      paymentAccount: this.account,
      amount,
      referenceType: ModelNameEnum.PurchaseInvoice,
      for: [
        {
          referenceType: ModelNameEnum.PurchaseInvoice,
          referenceName: this.name,
          amount,
        },
      ],
    });
    (payment as Payment).isWithholding = true;
    await payment.sync();
    await payment.submit();
    await this.load();
  }

  /** Lines whose GST can't be claimed, with that GST by account. */
  async getBlockedTaxes(): Promise<
    { item: PurchaseInvoiceItem; taxes: { account: string; amount: Money }[] }[]
  > {
    const blocked = [];
    for (const item of (this.items ?? []) as PurchaseInvoiceItem[]) {
      if (!item.blockedCredit || !item.tax) {
        continue;
      }
      const value = this.getItemTaxableAmount(item);
      const { details } = await this.getTax(item.tax);
      const taxes = ((details ?? []) as { account: string; rate: number }[])
        .map(({ account, rate }) => ({
          account,
          amount: value.mul(rate / 100),
        }))
        .filter(({ amount }) => !amount.isZero());
      blocked.push({ item, taxes });
    }
    return blocked;
  }

  /**
   * GST that can't be claimed is part of what the goods or service cost. On
   * goods received before the bill their value is already fixed, so it goes
   * to the cost of goods sold.
   */
  async getTaxPostings() {
    const postings = await super.getTaxPostings();
    const settings = this.fyo.singles.InventorySettings;
    for (const { item, taxes } of await this.getBlockedTaxes()) {
      const isReceivedStock =
        !!this.backReference &&
        item.account === settings?.stockReceivedButNotBilled;
      const cost = isReceivedStock
        ? (settings?.costOfGoodsSold as string)
        : item.account!;
      for (const { account, amount } of taxes) {
        const head = postings.find((posting) => posting.account === account);
        if (!head) {
          continue;
        }
        head.amount = head.amount.sub(amount);
        postings.push({ account: cost, amount });
      }
    }
    return postings.filter(({ amount }) => !amount.isZero());
  }

  async getTaxInStockCost() {
    const costs = new Map<string, Money>();
    const notBilled =
      this.fyo.singles.InventorySettings?.stockReceivedButNotBilled;
    if (this.backReference) {
      return costs;
    }
    for (const { item, taxes } of await this.getBlockedTaxes()) {
      if (item.account !== notBilled || !item.quantity) {
        continue;
      }
      const key = getReturnCostKey(item.item, item.batch);
      const tax = taxes.reduce(
        (sum, { amount }) => sum.add(amount),
        this.fyo.pesa(0)
      );
      // Lines of one item share a stock value, so spread the tax over all.
      const quantity = (this.items ?? [])
        .filter((line) => getReturnCostKey(line.item, line.batch) === key)
        .reduce((sum, line) => sum + (line.quantity ?? 0), 0);
      const rate = tax.mul(this.exchangeRate ?? 1).div(quantity);
      costs.set(key, (costs.get(key) ?? this.fyo.pesa(0)).add(rate));
    }
    return costs;
  }

  /** GST on this bill that was taken as credit, in company currency. */
  async getClaimedCredit(): Promise<ItcHeads> {
    const total = (head: string) =>
      postings
        .filter(({ account }) => account === head)
        .reduce((sum, { amount }) => sum.add(amount), this.fyo.pesa(0))
        .mul(this.exchangeRate ?? 1);
    const postings = await this.getTaxPostings();
    return { igst: total('IGST'), cgst: total('CGST'), sgst: total('SGST') };
  }

  /** GST owed to the government by us on this bill, in company currency. */
  getReverseChargeTax(): Money {
    const total = (this.taxes ?? []).reduce(
      (sum, tax) => sum.add(tax.amount ?? this.fyo.pesa(0)),
      this.fyo.pesa(0)
    );
    return total.mul(this.exchangeRate ?? 1);
  }

  // Under reverse charge the supplier is owed the bill without GST.
  async getUnroundedGrandTotal(): Promise<Money> {
    const total = await super.getUnroundedGrandTotal();
    if (!this.reverseCharge) {
      return total;
    }
    return (this.taxes ?? []).reduce(
      (sum, tax) => sum.sub(tax.amount ?? this.fyo.pesa(0)),
      total
    );
  }

  /**
   * The GST accounts are debited as on any bill (the input tax credit); under
   * reverse charge the other side is not the supplier but the tax we must
   * pay in cash. A return carries negative amounts and reverses it.
   */
  async postOtherCharges(posting: LedgerPosting): Promise<void> {
    if (!this.reverseCharge) {
      return;
    }
    const amount = this.getReverseChargeTax();
    if (amount.isZero()) {
      return;
    }
    const account = await getRcmAccount(this.fyo);
    if (amount.isNegative()) {
      await posting.debit(account, amount.neg());
    } else {
      await posting.credit(account, amount);
    }
  }

  placeOfSupply?: string;
  reverseCharge?: boolean;

  /** Purchases from abroad carry IGST (IGST Act, s.7(4)). */
  async getInterState(): Promise<boolean | undefined> {
    const { gstType } = await getPartyGst(this.fyo, this.party);
    if (gstType === 'Overseas') {
      return true;
    }
    return await isInterState(this.fyo, this.placeOfSupply);
  }

  async getTaxForPlace(tax: string | undefined): Promise<string | undefined> {
    return await getGstTaxFor(this.fyo, tax, await this.getInterState());
  }

  async change(ch: ChangeArg) {
    await super.change(ch);
    if (ch.changed === 'party' || ch.changed === 'placeOfSupply') {
      await applyGstType(this);
    }
    if (ch.changed === 'party' && !this.submitted) {
      for (const item of (this.items ?? []) as PurchaseInvoiceItem[]) {
        await item.refreshTax();
      }
    }
  }

  async beforeSync() {
    await super.beforeSync();
    // Lines given a tax explicitly (imports, returns) keep it; lines whose
    // tax comes from the item pick the GST type for this place of supply.
    await setPlaceOfSupply(this);
  }

  formulas: FormulaMap = {
    ...this.formulas,
    placeOfSupply: {
      formula: async () => await getPartyState(this.fyo, this.party),
      dependsOn: ['party'],
    },
    reverseCharge: {
      // Not while saving, which would undo an unticked box.
      formula: async () =>
        this.isSyncing
          ? undefined
          : (await getPartyGst(this.fyo, this.party)).reverseCharge,
      dependsOn: ['party'],
    },
    grandTotal: {
      formula: async () => await this.getGrandTotal(),
      dependsOn: ['reverseCharge', 'roundTotal'],
    },
    tdsSection: {
      formula: async () => {
        if (!this.party) {
          return '';
        }
        return (
          ((await this.fyo.getValue(
            ModelNameEnum.Party,
            this.party,
            'tdsSection'
          )) as string | undefined) ?? ''
        );
      },
      dependsOn: ['party'],
    },
    tdsAmount: {
      formula: async () => {
        if (this.submitted) {
          return;
        }
        const { amount } = await this.getTds();
        return this.fyo.pesa(amount);
      },
      dependsOn: [
        'party',
        'tdsSection',
        'date',
        'items',
        'netTotal',
        'discountAmount',
        'discountPercent',
      ],
    },
  };

  hidden: HiddenMap = {
    ...this.hidden,
    tdsBillValue: () => true,
    tdsBase: () => !this.tdsAmount?.isPositive(),
    tdsRate: () => !this.tdsAmount?.isPositive(),
    tdsAmount: () => !this.tdsSection,
  };

  static lists: ListsMap = {
    ...BasePurchaseInvoice.lists,
    tdsSection: () => getTdsSectionOptions(),
    placeOfSupply: () => Object.values(codeStateMap).sort(),
  };
}
