import { Fyo, t } from 'fyo';
import { DocValueMap } from 'fyo/core/types';
import { Doc } from 'fyo/model/doc';
import {
  CurrenciesMap,
  DefaultMap,
  FiltersMap,
  FormulaMap,
  HiddenMap,
} from 'fyo/model/types';
import { DEFAULT_CURRENCY } from 'fyo/utils/consts';
import { ValidationError } from 'fyo/utils/errors';
import { checkPeriodLock } from 'models/Transactional/periodLock';
import { Transactional } from 'models/Transactional/Transactional';
import {
  addItem,
  canApplyCouponCode,
  canApplyPricingRule,
  createLoyaltyPointEntry,
  filterPricingRules,
  getAddedLPWithGrandTotal,
  getExchangeRate,
  getNumberSeries,
  removeUnusedCoupons,
  getPricingRulesConflicts,
  removeLoyaltyPoint,
  roundFreeItemQty,
  getReturnQtyTotal,
  getReturnLoyaltyPoints,
  getItemQtyMap,
  getItemVisibility,
  validateLoyaltyProgram,
  getLoyaltyProgramTier,
  isLoyaltyProgramExpiredAndMaxed,
} from 'models/helpers';
import { StockTransfer } from 'models/inventory/StockTransfer';
import { validateBatch } from 'models/inventory/helpers';
import {
  updateUndeliveredOnBills,
  validateAgainstOrder,
} from '../Order/fulfilment';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { getDueDate } from 'utils/credit';
import { FieldTypeEnum, Schema } from 'schemas/types';
import { getIsNullOrUndef, joinMapLists, safeParseFloat } from 'utils';
import { Defaults } from '../Defaults/Defaults';
import { InvoiceItem } from '../InvoiceItem/InvoiceItem';
import type { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { Item } from '../Item/Item';
import { Party } from '../Party/Party';
import { Payment } from '../Payment/Payment';
import { Tax } from '../Tax/Tax';
import { TaxSummary } from '../TaxSummary/TaxSummary';
import { ReturnDocItem } from 'models/inventory/types';
import { AccountFieldEnum, PaymentTypeEnum } from '../Payment/types';
import { PricingRule } from '../PricingRule/PricingRule';
import { ApplicablePricingRules } from './types';
import { PricingRuleDetail } from '../PricingRuleDetail/PricingRuleDetail';
import { LoyaltyProgram } from '../LoyaltyProgram/LoyaltyProgram';
import { AppliedCouponCodes } from '../AppliedCouponCodes/AppliedCouponCodes';
import { CouponCode } from '../CouponCode/CouponCode';
import { SalesInvoice } from '../SalesInvoice/SalesInvoice';
import { SalesInvoiceItem } from '../SalesInvoiceItem/SalesInvoiceItem';
import { PricingRuleItem } from '../PricingRuleItem/PricingRuleItem';
import { getLinkedEntries } from 'src/utils/doc';

export type TaxDetail = {
  account: string;
  payment_account?: string;
  rate: number;
};

export type ReturnedItemData =
  | number
  | {
      quantity?: number;
      batches?: Record<string, number>;
    };

export type InvoiceTaxItem = {
  details: TaxDetail;
  exchangeRate?: number;
  fullAmount: Money;
  taxAmount: Money;
};

export abstract class Invoice extends Transactional {
  _taxes: Record<string, Tax> = {};
  taxes?: TaxSummary[];

  items?: InvoiceItem[];
  coupons?: AppliedCouponCodes[];
  party?: string;
  account?: string;
  currency?: string;
  priceList?: string;
  costCenter?: string;
  netTotal?: Money;
  roundTotal?: boolean;
  roundOff?: Money;
  grandTotal?: Money;
  baseGrandTotal?: Money;
  outstandingAmount?: Money;
  /** On a return: the part that settled the original invoice's balance */
  settledAmount?: Money;
  exchangeRate?: number;
  setDiscountAmount?: boolean;
  discountAmount?: Money;
  discountPercent?: number;
  loyaltyPoints?: number;
  availableLoyaltyPoints?: number;
  discountAfterTax?: boolean;
  stockNotTransferred?: number;
  loyaltyProgram?: string;
  backReference?: string;
  order?: string;
  submitted?: boolean;
  cancelled?: boolean;
  makeAutoPayment?: boolean;
  makeAutoStockTransfer?: boolean;

  isReturned?: boolean;
  returnAgainst?: string;
  isFullyReturned?: boolean;

  recurringVoucher?: string;
  recurringDate?: Date | null;
  salesPerson?: string;

  pricingRuleDetail?: PricingRuleDetail[];

  get isSales() {
    return (
      this.schemaName === 'SalesInvoice' ||
      this.schemaName === 'SalesQuote' ||
      this.schemaName === 'SalesOrder'
    );
  }

  /**
   * Quotes and orders share the invoice form but never post to the ledger,
   * take payments or move stock.
   */
  get isQuote() {
    return (
      this.schemaName === 'SalesQuote' ||
      this.schemaName === 'SalesOrder' ||
      this.schemaName === 'PurchaseOrder'
    );
  }

  get enableDiscounting() {
    return !!this.fyo.singles?.AccountingSettings?.enableDiscounting;
  }

  get isMultiCurrency() {
    if (!this.currency) {
      return false;
    }

    return this.fyo.singles.SystemSettings!.currency !== this.currency;
  }

  /** Rounding is to the rupee. A bill in dollars keeps its cents. */
  get isRounded() {
    return !!this.roundTotal && !this.isMultiCurrency;
  }

  get companyCurrency() {
    return this.fyo.singles.SystemSettings?.currency ?? DEFAULT_CURRENCY;
  }

  get stockTransferSchemaName() {
    return this.isSales
      ? ModelNameEnum.Shipment
      : ModelNameEnum.PurchaseReceipt;
  }

  get hasLinkedTransfers() {
    if (!this.submitted) {
      return false;
    }

    return this.getStockTransferred() > 0;
  }

  get hasLinkedPayments() {
    if (!this.submitted) {
      return false;
    }

    return !this.baseGrandTotal?.eq(this.outstandingAmount!);
  }

  get autoPaymentAccount(): string | null {
    const fieldname = this.isSales
      ? 'salesPaymentAccount'
      : 'purchasePaymentAccount';
    const value = this.fyo.singles.Defaults?.[fieldname];
    if (typeof value === 'string' && value.length) {
      return value;
    }

    return null;
  }

  get autoStockTransferLocation(): string | null {
    const fieldname = this.isSales
      ? 'shipmentLocation'
      : 'purchaseReceiptLocation';
    const value = this.fyo.singles.Defaults?.[fieldname];
    if (typeof value === 'string' && value.length) {
      return value;
    }

    return null;
  }

  /**
   * The tax template a line should use given this invoice's place of supply.
   * Regional models override this (India switches CGST + SGST and IGST).
   */
  getTaxForPlace(tax: string | undefined): Promise<string | undefined> {
    return Promise.resolve(tax);
  }

  get isReturn(): boolean {
    return !!this.returnAgainst;
  }

  constructor(schema: Schema, data: DocValueMap, fyo: Fyo) {
    super(schema, data, fyo);
    this._setGetCurrencies();
  }

  override duplicate(): Doc {
    const doc = super.duplicate() as Invoice;
    // A copy made by hand does not belong to a recurring schedule.
    doc.recurringVoucher = undefined;
    doc.recurringDate = null;
    return doc;
  }

  async validate() {
    await super.validate();
    if (this.isQuote) {
      return;
    }
    if (!this.submitted && this.loyaltyProgram) {
      const isExpiredOrMaxed = await isLoyaltyProgramExpiredAndMaxed(
        this.fyo,
        this.loyaltyProgram
      );

      if (isExpiredOrMaxed) {
        const { showToast } = await import('src/utils/interactive');

        showToast({
          type: 'warning',
          message: t`Loyalty program has expired or reached maximum usage`,
          duration: 'short',
        });
      }
    }

    if (
      this.enableDiscounting &&
      !this.fyo.singles?.AccountingSettings?.discountAccount
    ) {
      throw new ValidationError(this.fyo.t`Discount Account is not set.`);
    }
    if (this.isReturn && this.dueDate && !this.submitted) {
      // A return copies its bill's due date, which means nothing for it.
      this.dueDate = null;
    }
    if (
      !this.isQuote &&
      !this.isReturn &&
      this.dueDate &&
      this.date &&
      getDueDate(this.dueDate as Date, 0) < getDueDate(this.date as Date, 0)
    ) {
      throw new ValidationError(
        this.fyo.t`Due Date cannot be before the bill date.`
      );
    }
    await validateBatch(this);
    await validateAgainstOrder(this);
    await this._validatePricingRule();
  }

  /**
   * Submitting and cancelling an invoice also writes other documents, which
   * must be allowed too before anything is written.
   */
  async validatePeriodLock(action: 'submit' | 'cancel'): Promise<void> {
    await super.validatePeriodLock(action);

    // The automatic payment and stock transfer are dated now.
    if (
      action === 'submit' &&
      (this.makeAutoPayment || this.makeAutoStockTransfer)
    ) {
      await checkPeriodLock(
        this.fyo,
        new Date(),
        t`The automatic payment or stock entry`,
        action
      );
    }

    if (action !== 'cancel') {
      return;
    }

    const names = await this.getPaymentIds();
    if (!names.length) {
      return;
    }

    const payments = (await this.fyo.db.getAll(ModelNameEnum.Payment, {
      fields: ['name', 'date'],
      filters: { name: ['in', names], submitted: true, cancelled: false },
    })) as { name: string; date: Date }[];
    for (const { name, date } of payments) {
      await checkPeriodLock(this.fyo, date, t`Payment ${name}`, action);
    }
  }

  async beforeSubmit() {
    const partyDoc = (await this.fyo.doc.getDoc(
      ModelNameEnum.Party,
      this.party
    )) as Party;

    if (this.redeemLoyaltyPoints && (this.loyaltyPoints as number) > 0) {
      const currentPoints = partyDoc?.loyaltyPoints || 0;

      let pointsToBeEarned = 0;
      if (!this.isReturn && this.loyaltyProgram) {
        const loyaltyProgramDoc = (await this.fyo.doc.getDoc(
          ModelNameEnum.LoyaltyProgram,
          this.loyaltyProgram
        )) as LoyaltyProgram;

        const tier = getLoyaltyProgramTier(
          loyaltyProgramDoc,
          this?.grandTotal as Money
        );

        if (tier) {
          const collectionFactor = tier.collectionFactor as number;
          pointsToBeEarned =
            Math.round(this?.grandTotal?.float || 0) * collectionFactor;
        }
      }

      const totalAvailablePoints = currentPoints + pointsToBeEarned;
      if ((this.loyaltyPoints as number) > totalAvailablePoints) {
        throw new ValidationError(
          t`${
            this.party as string
          } only has ${currentPoints} points (${pointsToBeEarned} will be earned from this transaction)`
        );
      }
    } else if (
      (this.loyaltyPoints as number) > (partyDoc?.loyaltyPoints || 0)
    ) {
      throw new ValidationError(
        t`${this.party as string} only has ${
          partyDoc.loyaltyPoints as number
        } points`
      );
    }

    if (this.loyaltyProgram) {
      await validateLoyaltyProgram(this, this.loyaltyProgram);
    }

    await this._setReturnSettlement();
  }

  /**
   * A credit or debit note first settles what is still due on the invoice it
   * returns against (like Tally's Agst Ref). Only the rest, the part the
   * party has already paid, stays open on the note as a refund due. The
   * settled amount is stored on the note when it is posted, so cancelling
   * the note can give it back to the invoice.
   */
  async _setReturnSettlement() {
    if (!this.isReturn || !this.returnAgainst || this.isQuote) {
      return;
    }

    const returned = this.baseGrandTotal!.abs();
    const original = (await this.fyo.doc.getDoc(
      this.schemaName,
      this.returnAgainst
    )) as Invoice;
    const due = original.outstandingAmount ?? this.fyo.pesa(0);
    const settled = due.isPositive()
      ? due.lte(returned)
        ? due
        : returned
      : this.fyo.pesa(0);

    this.settledAmount = settled;
    this.outstandingAmount = returned.sub(settled);
  }

  async _applyReturnSettlement(direction: 1 | -1) {
    if (!this.isReturn || !this.returnAgainst || this.isQuote) {
      return;
    }

    const settled = this.settledAmount ?? this.fyo.pesa(0);
    if (settled.isZero()) {
      return;
    }

    const original = (await this.fyo.doc.getDoc(
      this.schemaName,
      this.returnAgainst
    )) as Invoice;
    const outstandingAmount = (
      original.outstandingAmount ?? this.fyo.pesa(0)
    ).add(direction === 1 ? settled.neg() : settled);
    await original.updateVoucherState({ outstandingAmount });
  }

  async afterSubmit() {
    await super.afterSubmit();
    if (this.isReturn) {
      await this._removeLoyaltyPointEntry();
      await this._updateIsItemsReturned();
      this.reduceUsedCountOfCoupons();
    }

    if (this.isQuote) {
      return;
    }

    // A return's refund due and what it settles on the original invoice are
    // worked out before it is posted (see _setReturnSettlement).
    await this._applyReturnSettlement(1);
    if (!this.isReturn) {
      const outstandingAmount = this.redeemLoyaltyPoints
        ? (await this.getLPAddedBaseGrandTotal()) ?? this.baseGrandTotal!
        : this.baseGrandTotal!;
      if (!this.outstandingAmount?.eq(outstandingAmount)) {
        await this.updateVoucherState({ outstandingAmount });
      }
      if (this.order) {
        // The goods may have gone out against the order already
        await updateUndeliveredOnBills(this.fyo, this.schemaName, this.order);
      }
    }

    await this.postWithholding();

    const party = (await this.fyo.doc.getDoc(
      ModelNameEnum.Party,
      this.party
    )) as Party;

    await party.updateOutstandingAmount();

    if (this.makeAutoPayment && this.autoPaymentAccount) {
      const payment = this.getPayment();
      await payment?.sync();
      await payment?.submit();
      await this.load();
    }

    if (this.makeAutoStockTransfer && this.autoStockTransferLocation) {
      const stockTransfer = await this.getStockTransfer(true);
      await stockTransfer?.sync();
      await stockTransfer?.submit();
      await this.load();
    }

    if (!this.isReturn) {
      await this._createLoyaltyPointEntry();
    }

    if (this.schemaName === ModelNameEnum.SalesInvoice) {
      this.updateUsedCountOfCoupons();
    }

    if (this.loyaltyProgram) {
      await this.updateUsedCountOfLoyaltyProgram();
    }
  }

  async afterCancel() {
    await super.afterCancel();
    if (this.isQuote) {
      return;
    }

    await this._cancelPayments();
    if (this.order && !this.isReturn) {
      await updateUndeliveredOnBills(this.fyo, this.schemaName, this.order);
    }
    await this._applyReturnSettlement(-1);
    await this._updatePartyOutStanding();
    await this._updateIsItemsReturned();
    await this._removeLoyaltyPointEntry();
    this.reduceUsedCountOfCoupons();

    if (this.loyaltyProgram) {
      await this.reduceUsedCountOfLoyaltyProgram();
    }
  }

  /**
   * Runs after the invoice is posted and before any automatic payment, so
   * that tax withheld (TDS, in the Indian model) settles part of the bill
   * first. Nothing by default.
   */
  postWithholding(): Promise<void> {
    return Promise.resolve();
  }

  async _removeLoyaltyPointEntry() {
    await removeLoyaltyPoint(this);
  }

  async _cancelPayments() {
    const paymentIds = await this.getPaymentIds();
    for (const paymentId of paymentIds) {
      const paymentDoc = (await this.fyo.doc.getDoc(
        'Payment',
        paymentId
      )) as Payment;
      await paymentDoc.cancel();
    }
  }

  async _updatePartyOutStanding() {
    const partyDoc = (await this.fyo.doc.getDoc(
      ModelNameEnum.Party,
      this.party
    )) as Party;

    await partyDoc.updateOutstandingAmount();
  }

  async afterDelete() {
    await super.afterDelete();
    const paymentIds = await this.getPaymentIds();
    for (const name of paymentIds) {
      const paymentDoc = await this.fyo.doc.getDoc(ModelNameEnum.Payment, name);
      await paymentDoc.delete();
    }
  }

  async getPaymentIds() {
    const payments = (await this.fyo.db.getAll('PaymentFor', {
      fields: ['parent'],
      filters: { referenceType: this.schemaName, referenceName: this.name! },
      orderBy: 'name',
    })) as { parent: string }[];

    if (payments.length != 0) {
      return [...new Set(payments.map(({ parent }) => parent))];
    }

    return [];
  }

  async getExchangeRate() {
    if (!this.currency) {
      return 1.0;
    }

    const currency = await this.fyo.getValue(
      ModelNameEnum.SystemSettings,
      'currency'
    );
    if (this.currency === currency) {
      return 1.0;
    }
    const exchangeRate = await getExchangeRate({
      fromCurrency: this.currency,
      toCurrency: currency as string,
    });

    return safeParseFloat(exchangeRate.toFixed(2));
  }

  /** Line amount after item discounts, before any invoice-level discount. */
  getItemTaxableAmount(item: InvoiceItem): Money {
    const amount = item.amount ?? this.fyo.pesa(0);
    const signedAmount =
      this.isReturn && amount.isPositive() ? amount.neg() : amount;
    const discount = this.getDiscountAmount(item);
    if (this.discountAfterTax) {
      return signedAmount.sub(discount);
    }

    return this.isReturn
      ? signedAmount.add(discount.abs())
      : signedAmount.sub(discount);
  }

  async getTaxItems(): Promise<InvoiceTaxItem[]> {
    const taxItems: InvoiceTaxItem[] = [];
    for (const item of this.items ?? []) {
      if (!item.tax) {
        continue;
      }

      const tax = await this.getTax(item.tax);
      const amount = this.getItemTaxableAmount(item);
      for (const details of (tax.details ?? []) as TaxDetail[]) {
        taxItems.push({
          details,
          exchangeRate: this.exchangeRate ?? 1,
          fullAmount: amount,
          taxAmount: amount.mul(details.rate / 100),
        });
      }
    }

    return taxItems;
  }

  async getTaxSummary() {
    const taxes: Record<
      string,
      {
        account: string;
        rate: number;
        amount: Money;
      }
    > = {};

    for (const { details, taxAmount } of await this.getTaxItems()) {
      const account = details.account;

      taxes[account] ??= {
        account,
        rate: details.rate,
        amount: this.fyo.pesa(0),
      };

      taxes[account].amount = taxes[account].amount.add(taxAmount);
    }

    type Summary = typeof taxes[string] & { idx: number };
    const taxArr: Summary[] = [];
    let idx = 0;
    for (const account in taxes) {
      const tax = taxes[account];
      if (tax.amount.isZero()) {
        continue;
      }

      taxArr.push({
        ...tax,
        idx,
      });
      idx += 1;
    }

    return taxArr;
  }

  async getTotalTax() {
    const taxArr = await this.getTaxSummary();
    return taxArr
      .map(({ amount }) => amount)
      .reduce((a, b) => a.add(b), this.fyo.pesa(0));
  }

  async getTax(tax: string) {
    if (!this._taxes[tax]) {
      this._taxes[tax] = await this.fyo.doc.getDoc('Tax', tax);
    }

    return this._taxes[tax];
  }

  getTotalDiscount() {
    if (!this.enableDiscounting) {
      return this.fyo.pesa(0);
    }

    const itemDiscountAmount = this.getItemDiscountAmount();
    const invoiceDiscountAmount = this.getInvoiceDiscountAmount();

    if (
      this.isReturn &&
      itemDiscountAmount.add(invoiceDiscountAmount).isPositive()
    ) {
      return itemDiscountAmount.add(invoiceDiscountAmount).neg();
    }

    return itemDiscountAmount.add(invoiceDiscountAmount);
  }

  /**
   * Charges outside the lines, posted before the round-off entry. Regional
   * models add theirs (India: TCS on sales, reverse charge on purchases).
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/require-await
  async postOtherCharges(posting: LedgerPosting): Promise<void> {
    return;
  }

  async getGrandTotal() {
    const total = await this.getUnroundedGrandTotal();
    if (!this.isRounded) {
      return total;
    }

    // Round half away from zero, so a return mirrors its invoice.
    const rounded = this.fyo.pesa(total.abs().round(0));
    return total.isNegative() ? rounded.neg() : rounded;
  }

  async getUnroundedGrandTotal(): Promise<Money> {
    if (this.redeemLoyaltyPoints) {
      return await this.getLPAddedBaseGrandTotal();
    }

    return this.getGrandTotalBeforeLoyalty();
  }

  private getGrandTotalBeforeLoyalty() {
    const totalDiscount = this.getTotalDiscount();
    const taxes = this.taxes ?? [];

    if (!taxes.length) {
      return (this.netTotal as Money).sub(totalDiscount);
    }

    const netTotal = this.netTotal!;
    if (this.discountAfterTax) {
      return taxes
        .reduce((sum, tax) => sum.add(tax.amount!), netTotal)
        .sub(totalDiscount);
    }

    return (taxes as Doc[])
      .map((doc) => doc.amount as Money)
      .reduce((a, b) => {
        if (this.isReturn) {
          return a.abs().add(b.abs()).neg();
        }

        return a.add(b);
      }, netTotal.abs())
      .sub(totalDiscount);
  }

  getInvoiceDiscountAmount() {
    if (!this.enableDiscounting) {
      return this.fyo.pesa(0);
    }

    if (this.setDiscountAmount) {
      const discount = this.discountAmount ?? this.fyo.pesa(0);
      return this.discountAfterTax && this.isReturn
        ? this.fyo.pesa(0).add(discount).abs().neg()
        : discount;
    }

    let totalItemAmounts = this.fyo.pesa(0);
    for (const item of this.items ?? []) {
      if (this.discountAfterTax) {
        totalItemAmounts = totalItemAmounts.add(item.itemTaxedTotal!);
      } else {
        totalItemAmounts = totalItemAmounts.add(item.itemDiscountedTotal!);
      }
    }

    return totalItemAmounts.percent(this.discountPercent ?? 0);
  }
  getDiscountAmount(
    item: InvoiceItem,
    amount = item.amount ?? this.fyo.pesa(0)
  ) {
    if (!this.enableDiscounting) {
      return this.fyo.pesa(0);
    }

    if (!this?.items?.length) {
      return this.fyo.pesa(0);
    }

    if (this.discountAfterTax) {
      if (item.setItemDiscountAmount) {
        const quantity = item.quantity ?? 1;
        return (item.itemDiscountAmount ?? this.fyo.pesa(0)).mul(
          this.isReturn ? -Math.abs(quantity) : quantity
        );
      }
      const signedAmount = this.isReturn ? amount.abs().neg() : amount;
      return signedAmount.percent(item.itemDiscountPercent ?? 0);
    }

    let discountAmount = this.fyo.pesa(0);
    if (item.setItemDiscountAmount) {
      discountAmount = discountAmount.add(
        (item.itemDiscountAmount ?? this.fyo.pesa(0)).mul(
          item.quantity as number
        )
      );
    } else {
      if (this.isReturn) {
        discountAmount = discountAmount.add(
          (item.amount ?? this.fyo.pesa(0)).mul(
            -Math.abs(item.itemDiscountPercent as number) / 100
          )
        );
      } else {
        discountAmount = discountAmount.add(
          (item.amount ?? this.fyo.pesa(0)).mul(
            (item.itemDiscountPercent ?? 0) / 100
          )
        );
      }
    }

    if (this.isReturn) {
      return discountAmount.neg();
    }

    return discountAmount;
  }
  getItemDiscountAmount() {
    if (!this.enableDiscounting) {
      return this.fyo.pesa(0);
    }

    if (!this?.items?.length) {
      return this.fyo.pesa(0);
    }

    let discountAmount = this.fyo.pesa(0);
    if (this.discountAfterTax) {
      return this.items.reduce(
        (sum, item) => sum.add(this.getDiscountAmount(item)),
        discountAmount
      );
    }

    for (const item of this.items) {
      if (item.setItemDiscountAmount) {
        discountAmount = discountAmount.add(
          (item.itemDiscountAmount ?? this.fyo.pesa(0)).mul(
            item.quantity as number
          )
        );
      } else {
        if (this.isReturn) {
          discountAmount = discountAmount.add(
            (item.amount ?? this.fyo.pesa(0)).mul(
              Math.abs(item.itemDiscountPercent as number) / 100
            )
          );
        } else {
          discountAmount = discountAmount.add(
            (item.amount ?? this.fyo.pesa(0)).mul(
              (item.itemDiscountPercent ?? 0) / 100
            )
          );
        }
      }
    }

    if (this.isReturn) {
      return discountAmount.neg();
    }

    return discountAmount;
  }
  getItemsDiscountedTotal(row: InvoiceItem) {
    if (this.discountAfterTax) {
      const amount = (row.rate ?? this.fyo.pesa(0)).mul(row.quantity ?? 1);
      return amount.sub(this.getDiscountAmount(row, amount));
    }

    const rate = row.rate ?? this.fyo.pesa(0);
    const quantity = row.quantity ?? 1;
    const itemDiscountAmount = row.itemDiscountAmount ?? this.fyo.pesa(0);
    const itemDiscountPercent = row.itemDiscountPercent ?? 0;

    if (row.setItemDiscountAmount && row.itemDiscountAmount?.isZero()) {
      return rate.mul(quantity);
    }

    if (!row.setItemDiscountAmount && row.itemDiscountPercent === 0) {
      return rate.mul(quantity);
    }

    const amount = rate.mul(quantity);
    if (row.setItemDiscountAmount) {
      return amount.sub(itemDiscountAmount);
    }

    return amount.mul(1 - itemDiscountPercent / 100);
  }

  async getReturnDoc(): Promise<Invoice | undefined> {
    if (!this.name) {
      return;
    }

    const docData = this.getValidDict(true, true);
    docData.pricingRuleDetail = [];
    // The supplier's credit note has its own number and date.
    delete docData.billNo;
    delete docData.billDate;
    delete docData.recurringVoucher;
    delete docData.recurringDate;
    const docItems = docData.items as DocValueMap[];

    if (!docItems) {
      return;
    }

    let returnDocItems: DocValueMap[] = [];

    const totalQtyOfReturnedItems: Record<
      string,
      number | { quantity?: number; batches?: Record<string, number> }
    > = await getReturnQtyTotal(this);

    const returnBalanceItemsQty = await this.fyo.db.getReturnBalanceItemsQty(
      this.schemaName,
      this.name
    );

    for (const item of docItems) {
      if (totalQtyOfReturnedItems) {
        if (item.isFreeItem) {
          returnDocItems.push({
            ...item,
            name: undefined,
            quantity: -(item.quantity as number),
            transferQuantity: -(
              (item.quantity as number) / (item.unitConversionFactor as number)
            ),
          });
          continue;
        }
        if (item.batch) {
          const returnData = totalQtyOfReturnedItems[item.item as string];
          if (typeof returnData === 'object' && returnData?.batches) {
            returnDocItems = docItems.map((docItem: DocValueMap) => {
              const qty = -returnData?.batches![docItem.batch as string] || 0;
              const transferQty =
                qty / ((docItem.unitConversionFactor as number) || 1);
              return {
                ...docItem,
                name: undefined,
                quantity: qty,
                transferQuantity: transferQty,
              };
            });
          }
        } else {
          returnDocItems = docItems.map((docItem: DocValueMap) => ({
            ...docItem,
            name: undefined,
            quantity: -(totalQtyOfReturnedItems[docItem.item as string] || 0),
            qty:
              -(totalQtyOfReturnedItems[docItem.item as string] as number) /
              (item.unitConversionFactor as number),
            transferQuantity: -(
              (totalQtyOfReturnedItems[docItem.item as string] as number) /
              (item.unitConversionFactor as number)
            ),
          }));
        }

        for (const row of returnDocItems) {
          row.itemDiscountedTotal = this.getItemsDiscountedTotal(
            row as InvoiceItem
          );
        }
        break;
      }

      const isItemExist = !!returnDocItems.filter(
        (balanceItem) => !item.batch && balanceItem.item === item.item
      ).length;

      if (isItemExist) {
        continue;
      }

      const returnedItem: ReturnDocItem | undefined =
        returnBalanceItemsQty![item.item as string];

      if (!returnedItem) {
        continue;
      }

      let quantity = returnedItem.quantity;
      let transferQuantity = quantity / (item.unitConversionFactor as number);

      let serialNumber: string | undefined =
        returnedItem.serialNumbers?.join('\n');

      if (
        item.batch &&
        returnedItem.batches &&
        returnedItem.batches[item.batch as string]
      ) {
        if (returnedItem.batches[item.batch as string].serialNumbers) {
          serialNumber =
            returnedItem.batches[item.batch as string].serialNumbers?.join(
              '\n'
            );
        }
        const returnedItemsData = totalQtyOfReturnedItems[
          item.item as string
        ] as ReturnedItemData;

        if (
          typeof returnedItemsData === 'object' &&
          returnedItemsData.batches
        ) {
          quantity = -returnedItemsData?.batches[item.batch as string];
          transferQuantity = quantity / (item.unitConversionFactor as number);
        }
      }

      returnDocItems.push({
        ...item,
        serialNumber,
        name: undefined,
        quantity: quantity,
        qty: transferQuantity,
        transferQuantity,
      });
    }

    returnDocItems = returnDocItems.filter(
      (docItems) => (docItems.quantity as number) < 0
    );

    const returnDocData = {
      ...docData,
      name: undefined,
      date: new Date(),
      items: returnDocItems,
      returnAgainst: docData.name,
    } as DocValueMap;

    const newReturnDoc = this.fyo.doc.getNewDoc(
      this.schema.name,
      returnDocData
    ) as Invoice;

    await newReturnDoc.runFormulas();
    return newReturnDoc;
  }

  updateUsedCountOfCoupons() {
    this.coupons?.map(async (coupon) => {
      const couponDoc = await this.fyo.doc.getDoc(
        ModelNameEnum.CouponCode,
        coupon.coupons
      );

      await couponDoc.setAndSync({ used: (couponDoc.used as number) + 1 });
    });
  }
  reduceUsedCountOfCoupons() {
    if (!this.coupons?.length) {
      return;
    }

    this.coupons?.map(async (coupon) => {
      const couponDoc = await this.fyo.doc.getDoc(
        ModelNameEnum.CouponCode,
        coupon.coupons
      );

      await couponDoc.setAndSync({ used: (couponDoc.used as number) - 1 });
    });
  }

  async updateUsedCountOfLoyaltyProgram() {
    if (!this.loyaltyProgram) {
      return;
    }

    const loyaltyProgramDoc = await this.fyo.doc.getDoc(
      ModelNameEnum.LoyaltyProgram,
      this.loyaltyProgram
    );

    const maximumUse = loyaltyProgramDoc.maximumUse as number;
    const used = (loyaltyProgramDoc.used as number) || 0;

    if (this.redeemLoyaltyPoints) {
      const newUsedCount = used + 1;

      if (maximumUse > 0 && newUsedCount >= maximumUse) {
        await loyaltyProgramDoc.setAndSync({
          used: newUsedCount,
          isEnabled: false,
        });
      } else {
        await loyaltyProgramDoc.setAndSync({
          used: newUsedCount,
        });
      }
    }
  }

  async reduceUsedCountOfLoyaltyProgram() {
    if (!this.loyaltyProgram) {
      return;
    }

    const loyaltyProgramDoc = await this.fyo.doc.getDoc(
      ModelNameEnum.LoyaltyProgram,
      this.loyaltyProgram
    );

    const maximumUse = loyaltyProgramDoc.maximumUse as number;
    const used = (loyaltyProgramDoc.used as number) || 0;
    const newUsedCount = used - 1;

    if (this.redeemLoyaltyPoints) {
      if (newUsedCount < maximumUse) {
        await loyaltyProgramDoc.setAndSync({
          used: newUsedCount,
          isEnabled: true,
        });
      } else {
        await loyaltyProgramDoc.setAndSync({
          used: newUsedCount,
        });
      }
    }
  }

  async _updateIsItemsReturned() {
    if (!this.isReturn || !this.returnAgainst || this.isQuote) {
      return;
    }

    const returnInvoices = await this.fyo.db.getAll(this.schema.name, {
      fields: ['name'],
      limit: 1,
      filters: {
        submitted: true,
        cancelled: false,
        returnAgainst: this.returnAgainst,
      },
    });

    const isReturned = !!returnInvoices.length;
    const invoiceDoc = await this.fyo.doc.getDoc(
      this.schemaName,
      this.returnAgainst
    );
    const values: DocValueMap = { isReturned };
    if (this.schemaName === ModelNameEnum.SalesInvoice) {
      const remaining = await getReturnQtyTotal(invoiceDoc as Invoice);
      values.isFullyReturned =
        isReturned &&
        Object.values(remaining).every((value) =>
          typeof value === 'number' ? value === 0 : value.quantity === 0
        );
    }

    await invoiceDoc.updateVoucherState(values);
  }

  async _createLoyaltyPointEntry() {
    if (!this.loyaltyProgram) {
      return;
    }

    const loyaltyProgramDoc = (await this.fyo.doc.getDoc(
      ModelNameEnum.LoyaltyProgram,
      this.loyaltyProgram
    )) as LoyaltyProgram;

    const invoiceDate = this.date as Date;
    const fromDate = loyaltyProgramDoc.fromDate as Date;
    const toDate = loyaltyProgramDoc.toDate as Date;

    const normalizedInvoiceDate = new Date(invoiceDate);
    normalizedInvoiceDate.setHours(0, 0, 0, 0);

    const normalizedFromDate = new Date(fromDate);
    normalizedFromDate.setHours(0, 0, 0, 0);

    const normalizedToDate = new Date(toDate);
    normalizedToDate.setHours(0, 0, 0, 0);

    if (normalizedToDate.getTime() < normalizedInvoiceDate.getTime()) {
      return;
    }

    if (
      normalizedInvoiceDate.getTime() >= normalizedFromDate.getTime() &&
      normalizedInvoiceDate.getTime() <= normalizedToDate.getTime()
    ) {
      const party = (await this.loadAndGetLink('party')) as Party;

      await createLoyaltyPointEntry(this);
      await party.updateLoyaltyPoints();
    }
  }

  async _validateHasLinkedReturnInvoices() {
    if (!this.name || this.isReturn || this.isQuote) {
      return;
    }

    const returnInvoices = await this.fyo.db.getAll(this.schemaName, {
      filters: {
        returnAgainst: this.name,
        cancelled: false,
      },
    });

    if (!returnInvoices.length) {
      return;
    }

    const names = returnInvoices.map(({ name }) => name).join(', ');
    throw new ValidationError(
      this.fyo
        .t`Cannot cancel ${this.name} because of the following ${this.schema.label}: ${names}`
    );
  }

  async getLPAddedBaseGrandTotal() {
    const totalDiscount = this.getTotalDiscount();

    let baseTotal: Money;

    if (this.discountAfterTax) {
      baseTotal = this.getGrandTotalBeforeLoyalty();
    } else if (!this.taxes?.length) {
      baseTotal = (this.netTotal as Money).sub(totalDiscount);
    } else {
      baseTotal = this.taxes
        .map((doc) => doc.amount as Money)
        .reduce((a, b) => a.add(b.abs()), (this.netTotal as Money).abs())
        .sub(totalDiscount);
    }
    if (!this.isReturn) {
      const totalLoyaltyAmount = await getAddedLPWithGrandTotal(
        this.fyo,
        this.loyaltyProgram as string,
        this.loyaltyPoints as number
      );

      return baseTotal.sub(totalLoyaltyAmount);
    }

    if (this.isReturn) {
      const loyaltyAmount = await getReturnLoyaltyPoints(this);

      const totalAmount = baseTotal.abs().sub(loyaltyAmount);

      if (this.discountAfterTax) {
        this.loyaltyPoints = totalAmount.isNegative()
          ? baseTotal.abs().float
          : loyaltyAmount;
        return totalAmount.isNegative() ? this.fyo.pesa(0) : totalAmount.neg();
      }

      this.loyaltyPoints = loyaltyAmount;
      if (totalAmount.isNegative()) {
        this.loyaltyPoints = totalAmount.abs().float - Math.abs(loyaltyAmount);
        return this.fyo.pesa(0);
      }

      return baseTotal.abs().sub(loyaltyAmount);
    }

    return baseTotal;
  }

  formulas: FormulaMap = {
    dueDate: {
      formula: async () => {
        if (this.isQuote || this.isReturn || !this.party || !this.date) {
          return null;
        }

        const creditDays = (await this.fyo.getValue(
          ModelNameEnum.Party,
          this.party,
          'creditDays'
        )) as number | undefined;
        return getDueDate(this.date as Date, creditDays ?? 0);
      },
      dependsOn: ['party', 'date'],
    },
    account: {
      formula: async () => {
        const account = (await this.fyo.getValue(
          'Party',
          this.party!,
          'defaultAccount'
        )) as string | null;
        if (account) {
          return account;
        }

        // Someone who both buys and sells has no account of their own.
        const usual = this.isSales ? 'Debtors' : 'Creditors';
        return (await this.fyo.db.exists('Account', usual)) ? usual : '';
      },
      dependsOn: ['party'],
    },
    loyaltyProgram: {
      formula: async () => {
        const partyDoc = await this.fyo.doc.getDoc(
          ModelNameEnum.Party,
          this.party
        );
        const loyaltyProgramName = partyDoc?.loyaltyProgram as string;

        if (!loyaltyProgramName) {
          return '';
        }

        return loyaltyProgramName;
      },
      dependsOn: ['party', 'name'],
    },
    availableLoyaltyPoints: {
      formula: async () => {
        if (!this.party) {
          return 0;
        }

        const loyaltyProgramName = this.loyaltyProgram as string;
        if (loyaltyProgramName) {
          const isExpiredAndMaxed = await isLoyaltyProgramExpiredAndMaxed(
            this.fyo,
            loyaltyProgramName
          );
          if (isExpiredAndMaxed) {
            return 0;
          }
        }

        const loyaltyPoints = await this.fyo.getValue(
          ModelNameEnum.Party,
          this.party,
          'loyaltyPoints'
        );
        return loyaltyPoints || 0;
      },
      dependsOn: ['party', 'loyaltyProgram'],
    },
    currency: {
      formula: async () => {
        const currency = (await this.fyo.getValue(
          'Party',
          this.party!,
          'currency'
        )) as string;

        if (!getIsNullOrUndef(currency)) {
          return currency;
        }
        return this.fyo.singles.SystemSettings!.currency as string;
      },
      dependsOn: ['party'],
    },
    priceList: {
      // The party's own price list, when it is enabled and meant for this
      // side (sales or purchase). Choosing a party switches to its list; a
      // list picked by hand afterwards is kept.
      formula: async (fieldname) => {
        const partyChanged = fieldname === 'party';
        if (!this.party || (this.priceList && !partyChanged)) {
          return this.priceList;
        }

        const name = (await this.fyo.getValue(
          ModelNameEnum.Party,
          this.party,
          'priceList'
        )) as string | undefined;
        if (!name) {
          return this.priceList;
        }

        const [list] = (await this.fyo.db.getAllRaw(ModelNameEnum.PriceList, {
          fields: ['isEnabled', 'isSales', 'isPurchase'],
          filters: { name },
        })) as { isEnabled: number; isSales: number; isPurchase: number }[];
        const fits = this.isSales ? list?.isSales : list?.isPurchase;
        return list?.isEnabled && fits ? name : this.priceList;
      },
      dependsOn: ['party'],
    },
    exchangeRate: {
      formula: async () => {
        if (
          this.currency ===
          (this.fyo.singles.SystemSettings?.currency ?? DEFAULT_CURRENCY)
        ) {
          return 1;
        }

        if (this.exchangeRate && this.exchangeRate !== 1) {
          return this.exchangeRate;
        }

        return await this.getExchangeRate();
      },
      dependsOn: ['party', 'currency'],
    },
    netTotal: { formula: () => this.getSum('items', 'amount', false) },
    taxes: { formula: async () => await this.getTaxSummary() },
    grandTotal: {
      formula: async () => await this.getGrandTotal(),
      dependsOn: ['loyaltyPoints', 'roundTotal'],
    },
    roundOff: {
      formula: async () =>
        this.isRounded
          ? (this.grandTotal as Money).sub(
              // As printed: the total before rounding, to the paisa.
              this.fyo.pesa((await this.getUnroundedGrandTotal()).round(2))
            )
          : this.fyo.pesa(0),
      dependsOn: ['grandTotal'],
    },
    baseGrandTotal: {
      formula: () => (this.grandTotal as Money).mul(this.exchangeRate! ?? 1),
      dependsOn: ['grandTotal', 'exchangeRate'],
    },
    outstandingAmount: {
      formula: async () => {
        if (this.submitted) {
          return;
        }
        if (this.isReturn) {
          const sinvreturnedDoc = (await this.fyo.doc.getDoc(
            this.schemaName,
            this.returnAgainst
          )) as Invoice;
          // Preview of the refund due: what the return leaves after settling
          // the original's balance. Fixed again when the return is posted.
          const returned = (this.baseGrandTotal ?? this.fyo.pesa(0)).abs();
          const due = sinvreturnedDoc.outstandingAmount ?? this.fyo.pesa(0);
          return due.gte(returned)
            ? this.fyo.pesa(0)
            : due.isPositive()
            ? returned.sub(due)
            : returned;
        }

        return this.baseGrandTotal;
      },
      dependsOn: ['discountAmount', 'discountPercent'],
    },
    stockNotTransferred: {
      formula: async () => {
        if (this.submitted) {
          return;
        }
        if (this.isReturn) {
          const sinvreturnedDoc = (await this.fyo.doc.getDoc(
            this.schemaName,
            this.returnAgainst
          )) as Invoice;

          if (sinvreturnedDoc.stockNotTransferred === 0) {
            return this.getStockNotTransferred();
          } else {
            return 0;
          }
        }

        return this.getStockNotTransferred();
      },
      dependsOn: ['items'],
    },
    makeAutoPayment: {
      formula: () => !!this.autoPaymentAccount,
      dependsOn: [],
    },
    makeAutoStockTransfer: {
      formula: () =>
        !!this.fyo.singles.AccountingSettings?.enableInventory &&
        !!this.autoStockTransferLocation,
      dependsOn: [],
    },
    isPricingRuleApplied: {
      formula: async () => {
        if (!this.fyo.singles.AccountingSettings?.enablePricingRule) {
          return false;
        }

        const pricingRule = await this.getPricingRule();

        if (pricingRule) {
          await this.appendPricingRuleDetail(pricingRule);
          return !!pricingRule;
        } else {
          this.pricingRuleDetail = [];
          return false;
        }
      },
      dependsOn: ['items', 'coupons'],
    },
  };

  getStockTransferred() {
    return (this.items ?? []).reduce(
      (acc, item) =>
        (item.quantity ?? 0) - (item.stockNotTransferred ?? 0) + acc,
      0
    );
  }

  getTotalQuantity() {
    return (this.items ?? []).reduce(
      (acc, item) => acc + (item.quantity ?? 0),
      0
    );
  }

  getStockNotTransferred() {
    return (this.items ?? []).reduce(
      (acc, item) => (item.stockNotTransferred ?? 0) + acc,
      0
    );
  }

  getItemDiscountedAmounts() {
    let itemDiscountedAmounts = this.fyo.pesa(0);
    for (const item of this.items ?? []) {
      itemDiscountedAmounts = itemDiscountedAmounts.add(
        item.itemDiscountedTotal ?? item.amount!
      );
    }
    return itemDiscountedAmounts;
  }

  hidden: HiddenMap = {
    dueDate: () => this.isQuote || this.isReturn,
    costCenter: () =>
      !this.fyo.singles.AccountingSettings?.enableCostCenters &&
      !this.costCenter,
    makeAutoPayment: () => {
      if (this.submitted) {
        return true;
      }

      return !this.autoPaymentAccount;
    },
    makeAutoStockTransfer: () => {
      if (this.submitted) {
        return true;
      }

      if (!this.fyo.singles.AccountingSettings?.enableInventory) {
        return true;
      }

      return !this.autoStockTransferLocation;
    },
    setDiscountAmount: () => true || !this.enableDiscounting,
    discountAmount: () =>
      true || !(this.enableDiscounting && !!this.setDiscountAmount),
    discountPercent: () =>
      true || !(this.enableDiscounting && !this.setDiscountAmount),
    discountAfterTax: () => !this.enableDiscounting,
    taxes: () => !this.taxes?.length,
    baseGrandTotal: () =>
      this.exchangeRate === 1 || this.baseGrandTotal!.isZero(),
    roundTotal: () =>
      this.isMultiCurrency ||
      (!this.roundTotal &&
        !this.fyo.singles.AccountingSettings?.roundInvoiceTotal),
    roundOff: () => !this.roundOff || this.roundOff.isZero(),
    terms: () => !(this.terms || !(this.isSubmitted || this.isCancelled)),
    attachment: () =>
      !(this.attachment || !(this.isSubmitted || this.isCancelled)),
    backReference: () => !this.backReference,
    quote: () => !this.quote,
    loyaltyProgram: () => !this.loyaltyProgram,
    availableLoyaltyPoints: () => !this.loyaltyProgram || this.isReturn,
    loyaltyPoints: () => !this.redeemLoyaltyPoints || this.isReturn,
    redeemLoyaltyPoints: () => {
      if (!this.loyaltyProgram || this.isReturn) {
        return true;
      }

      return (this.availableLoyaltyPoints ?? 0) <= 0;
    },
    coupons: () =>
      !this.coupons?.length &&
      (this.isSubmitted ||
        !this.fyo.singles.AccountingSettings?.enableCouponCode),
    priceList: () =>
      !this.fyo.singles.AccountingSettings?.enablePriceList ||
      (!this.canEdit && !this.priceList),
    returnAgainst: () =>
      (this.isSubmitted || this.isCancelled) && !this.returnAgainst,
    pricingRuleDetail: () =>
      !this.fyo.singles.AccountingSettings?.enablePricingRule ||
      !this.pricingRuleDetail?.length,
  };

  static defaults: DefaultMap = {
    makeAutoPayment: (doc) =>
      doc instanceof Invoice && !!doc.autoPaymentAccount,
    makeAutoStockTransfer: (doc) =>
      !!doc.fyo.singles.AccountingSettings?.enableInventory &&
      doc instanceof Invoice &&
      !!doc.autoStockTransferLocation,
    numberSeries: (doc) => getNumberSeries(doc.schemaName, doc.fyo),
    roundTotal: (doc) =>
      !!doc.fyo.singles.AccountingSettings?.roundInvoiceTotal,
    terms: (doc) => {
      const defaults = doc.fyo.singles.Defaults;
      if (doc.schemaName === ModelNameEnum.SalesInvoice) {
        return defaults?.salesInvoiceTerms ?? '';
      }

      return defaults?.purchaseInvoiceTerms ?? '';
    },
    date: () => new Date(),
  };

  static filters: FiltersMap = {
    party: (doc: Doc) => ({
      role: ['in', [doc.isSales ? 'Customer' : 'Supplier', 'Both']],
    }),
    account: (doc: Doc) => ({
      isGroup: false,
      accountType: doc.isSales ? 'Receivable' : 'Payable',
    }),
    numberSeries: (doc: Doc) => ({ referenceType: doc.schemaName }),
    priceList: (doc: Doc) => ({
      isEnabled: true,
      ...(doc.isSales ? { isSales: true } : { isPurchase: true }),
    }),
  };

  static createFilters: FiltersMap = {
    party: (doc: Doc) => ({
      role: doc.isSales ? 'Customer' : 'Supplier',
    }),
  };

  getCurrencies: CurrenciesMap = {
    baseGrandTotal: () => this.companyCurrency,
    outstandingAmount: () => this.companyCurrency,
  };
  _getCurrency() {
    if (this.exchangeRate === 1) {
      return this.companyCurrency;
    }

    return this.currency ?? DEFAULT_CURRENCY;
  }
  _setGetCurrencies() {
    const currencyFields = this.schema.fields.filter(
      ({ fieldtype }) => fieldtype === FieldTypeEnum.Currency
    );

    for (const { fieldname } of currencyFields) {
      this.getCurrencies[fieldname] ??= this._getCurrency.bind(this);
    }
  }

  getPayment(): Payment | null {
    if (!this.isSubmitted) {
      return null;
    }

    const outstandingAmount = this.outstandingAmount;
    if (!outstandingAmount) {
      return null;
    }

    if (this.outstandingAmount?.isZero()) {
      return null;
    }

    let accountField: AccountFieldEnum = AccountFieldEnum.Account;
    let paymentType: PaymentTypeEnum = PaymentTypeEnum.Receive;
    let referenceType: 'SalesInvoice' | 'PurchaseInvoice';

    if (this.isSales) {
      referenceType = 'SalesInvoice';
      if (this.isReturn) {
        accountField = AccountFieldEnum.PaymentAccount;
        paymentType = PaymentTypeEnum.Pay;
      }
    } else {
      referenceType = 'PurchaseInvoice';
      accountField = AccountFieldEnum.PaymentAccount;
      paymentType = PaymentTypeEnum.Pay;

      if (this.isReturn) {
        accountField = AccountFieldEnum.Account;
        paymentType = PaymentTypeEnum.Receive;
      }
    }
    const paymentAmount = outstandingAmount.abs();

    const data = {
      party: this.party,
      date: new Date().toISOString(),
      paymentType,
      amount: paymentAmount,
      [accountField]: this.account,
      referenceType,
      for: [
        {
          referenceType: this.schemaName,
          referenceName: this.name,
          amount: paymentAmount,
        },
      ],
    };

    if (this.makeAutoPayment && this.autoPaymentAccount) {
      const autoPaymentAccount = this.isSales ? 'paymentAccount' : 'account';
      data[autoPaymentAccount] = this.autoPaymentAccount;
    }

    return this.fyo.doc.getNewDoc(ModelNameEnum.Payment, data) as Payment;
  }
  async getStockTransfer(isAuto = false): Promise<StockTransfer | null> {
    if (!this.isSubmitted) {
      return null;
    }

    let linkedEntries;

    if (this.returnAgainst) {
      const sinvDoc = (await this.fyo.doc.getDoc(
        ModelNameEnum.SalesInvoice,
        this.returnAgainst
      )) as SalesInvoice;

      linkedEntries = await getLinkedEntries(sinvDoc);
    }

    const itemVisibility = await getItemVisibility(this.fyo);

    if (!this.stockNotTransferred && itemVisibility === 'Inventory Items') {
      return null;
    }

    const schemaName = this.stockTransferSchemaName;
    const defaults = (this.fyo.singles.Defaults as Defaults) ?? {};
    let terms;
    let numberSeries;

    if (this.isSales) {
      terms = defaults.shipmentTerms ?? '';
      numberSeries = defaults.shipmentNumberSeries ?? undefined;
    } else {
      terms = defaults.purchaseReceiptTerms ?? '';
      numberSeries = defaults.purchaseReceiptNumberSeries ?? undefined;
    }

    const data = {
      party: this.party,
      date: new Date().toISOString(),
      terms,
      numberSeries,
      backReference: this.name,
      order: this.order,
      returnAgainst: linkedEntries ? linkedEntries.Shipment![0] : '',
    };

    let location = this.autoStockTransferLocation;
    if (!location) {
      location = this.fyo.singles.InventorySettings?.defaultLocation ?? null;
    }

    if (isAuto && !location) {
      return null;
    }

    const transfer = this.fyo.doc.getNewDoc(schemaName, data) as StockTransfer;

    for (const row of this.items ?? []) {
      if (!row.item) {
        continue;
      }

      const itemDoc = (await row.loadAndGetLink('item')) as Item;
      if (isAuto && (itemDoc.hasBatch || itemDoc.hasSerialNumber)) {
        continue;
      }

      const isFreeItem = row.isFreeItem ?? false;
      if (isFreeItem) {
        await transfer.append('items', {
          item: row.item,
          quantity: row.quantity,
          location,
          rate: this.fyo.pesa(0),
          batch: row.batch || null,
          description: row.description,
          hsnCode: row.hsnCode,
          isFreeItem,
        });
        continue;
      }

      let quantity;
      if (itemDoc.trackItem) {
        quantity = row.stockNotTransferred;
      } else {
        quantity = row.quantity;
      }

      const item = row.item;
      const batch = row.batch || null;
      const description = row.description;
      const hsnCode = row.hsnCode;
      let rate = row.rate as Money;

      if (this.exchangeRate && this.exchangeRate > 1) {
        rate = rate.mul(this.exchangeRate);
      }

      if (!quantity && itemVisibility === 'Inventory Items') {
        continue;
      }

      if (isAuto) {
        const stock =
          (await this.fyo.db.getStockQuantity(
            item,
            location!,
            undefined,
            data.date
          )) ?? 0;

        if (stock < (quantity as number)) {
          continue;
        }
      }

      await transfer.append('items', {
        item,
        quantity,
        location,
        rate,
        batch,
        description,
        hsnCode,
        orderItem: row.orderItem,
      });
    }

    if (!transfer.items?.length) {
      return null;
    }

    return transfer;
  }

  async beforeSync(): Promise<void> {
    await super.beforeSync();

    if (this.pricingRuleDetail?.length) {
      await this.applyProductDiscount();
    } else {
      this.clearFreeItems();
    }

    await removeUnusedCoupons(this as SalesInvoice);
  }

  async beforeCancel(): Promise<void> {
    await super.beforeCancel();
    await this._validateStockTransferCancelled();
    await this._validateHasLinkedReturnInvoices();
  }

  async beforeDelete(): Promise<void> {
    await super.beforeCancel();
    await this._validateStockTransferCancelled();
    await this._deleteCancelledStockTransfers();
  }

  async _deleteCancelledStockTransfers() {
    const schemaName = this.stockTransferSchemaName;
    const transfers = await this._getLinkedStockTransferNames(true);

    for (const { name } of transfers) {
      const st = await this.fyo.doc.getDoc(schemaName, name);
      await st.delete();
    }
  }

  async _validateStockTransferCancelled() {
    const schemaName = this.stockTransferSchemaName;
    const transfers = await this._getLinkedStockTransferNames(false);
    if (!transfers?.length) {
      return;
    }

    const names = transfers.map(({ name }) => name).join(', ');
    const label = this.fyo.schemaMap[schemaName]?.label ?? schemaName;
    throw new ValidationError(
      this.fyo.t`Cannot cancel ${this.schema.label} ${this
        .name!} because of the following ${label}: ${names}`
    );
  }

  async _getLinkedStockTransferNames(cancelled: boolean) {
    const name = this.name;
    if (!name) {
      throw new ValidationError(`Name not found for ${this.schema.label}`);
    }

    const schemaName = this.stockTransferSchemaName;
    const transfers = (await this.fyo.db.getAllRaw(schemaName, {
      fields: ['name'],
      filters: { backReference: this.name!, cancelled },
    })) as { name: string }[];
    return transfers;
  }

  async getLinkedPayments() {
    if (!this.hasLinkedPayments) {
      return [];
    }

    const paymentFors = (await this.fyo.db.getAllRaw('PaymentFor', {
      fields: ['parent', 'amount'],
      filters: { referenceName: this.name!, referenceType: this.schemaName },
    })) as { parent: string; amount: string }[];

    const payments = (await this.fyo.db.getAllRaw('Payment', {
      fields: ['name', 'date', 'submitted', 'cancelled'],
      filters: { name: ['in', paymentFors.map((p) => p.parent)] },
    })) as {
      name: string;
      date: string;
      submitted: number;
      cancelled: number;
    }[];

    return joinMapLists(payments, paymentFors, 'name', 'parent')
      .map((j) => ({
        name: j.name,
        date: new Date(j.date),
        submitted: !!j.submitted,
        cancelled: !!j.cancelled,
        amount: this.fyo.pesa(j.amount),
      }))
      .sort((a, b) => a.date.valueOf() - b.date.valueOf());
  }

  async getLinkedStockTransfers() {
    if (!this.hasLinkedTransfers) {
      return [];
    }

    const schemaName = this.stockTransferSchemaName;
    const transfers = (await this.fyo.db.getAllRaw(schemaName, {
      fields: ['name', 'date', 'submitted', 'cancelled'],
      filters: { backReference: this.name! },
    })) as {
      name: string;
      date: string;
      submitted: number;
      cancelled: number;
    }[];

    const itemSchemaName = schemaName + 'Item';
    const transferItems = (await this.fyo.db.getAllRaw(itemSchemaName, {
      fields: ['parent', 'quantity', 'location', 'amount'],
      filters: {
        parent: ['in', transfers.map((t) => t.name)],
        item: ['in', this.items!.map((i) => i.item!)],
      },
    })) as {
      parent: string;
      quantity: number;
      location: string;
      amount: string;
    }[];

    return joinMapLists(transfers, transferItems, 'name', 'parent')
      .map((j) => ({
        name: j.name,
        date: new Date(j.date),
        submitted: !!j.submitted,
        cancelled: !!j.cancelled,
        amount: this.fyo.pesa(j.amount),
        location: j.location,
        quantity: j.quantity,
      }))
      .sort((a, b) => a.date.valueOf() - b.date.valueOf());
  }

  async addItem(name: string) {
    return await addItem(name, this);
  }

  async appendPricingRuleDetail(
    applicablePricingRule: ApplicablePricingRules[]
  ) {
    await this.set('pricingRuleDetail', null);

    for (const doc of applicablePricingRule) {
      await this.append('pricingRuleDetail', {
        referenceName: doc.pricingRule.name,
        referenceItem: doc.applyOnItem,
      });
    }
  }

  clearFreeItems() {
    if (this.pricingRuleDetail?.length || !this.items || this.isReturn) {
      return;
    }

    for (const item of this.items) {
      if (item.isFreeItem) {
        this.items = this.items?.filter(
          (invoiceItem) => invoiceItem.name !== item.name
        );
      }
    }
  }

  async applyProductDiscount() {
    if (!this.items || (await this.ignorePricingRules())) {
      return;
    }

    if (!this.isReturn) {
      this.items = this.items.filter((item) => !item.isFreeItem);
    }

    for (const item of this.items) {
      const pricingRuleDetailForItem = this.pricingRuleDetail?.filter(
        (doc) => doc.referenceItem === item.item
      );

      if (!pricingRuleDetailForItem?.length) {
        continue;
      }

      const pricingRuleDoc = (await this.fyo.doc.getDoc(
        ModelNameEnum.PricingRule,
        pricingRuleDetailForItem[0].referenceName
      )) as PricingRule;

      if (pricingRuleDoc.discountType === 'Price Discount') {
        continue;
      }

      const appliedItems = pricingRuleDoc.appliedItems?.map((doc) => doc.item);
      if (!appliedItems?.includes(item.item)) {
        continue;
      }

      const canApplyPRLOnItem = canApplyPricingRule(
        pricingRuleDoc,
        this.date as Date,
        item.quantity as number,
        item.amount as Money
      );

      if (!canApplyPRLOnItem) {
        continue;
      }

      let roundFreeItemQuantity = pricingRuleDoc.freeItemQuantity as number;

      if (pricingRuleDoc.isRecursive) {
        roundFreeItemQuantity =
          (item.quantity as number) / (pricingRuleDoc.recurseEvery as number);
      }

      if (pricingRuleDoc.roundFreeItemQty) {
        roundFreeItemQuantity = roundFreeItemQty(
          roundFreeItemQuantity,
          'floor'
        );
      }

      if (roundFreeItemQuantity <= 0) {
        throw new ValidationError(
          t`Free item "${
            pricingRuleDoc.freeItem as string
          }" was not added due to zero
           quantity`
        );
      }

      const freeItem = pricingRuleDoc.freeItem as string;
      const itemQtyMap = await getItemQtyMap(this as SalesInvoice);
      const availableQty = itemQtyMap[freeItem]?.availableQty ?? 0;

      if (availableQty < roundFreeItemQuantity) {
        continue;
      }

      await this.append('items', {
        item: freeItem,
        quantity: roundFreeItemQuantity,
        isFreeItem: true,
        pricingRule: pricingRuleDoc.title,
        unit: pricingRuleDoc.freeItemUnit,
      });
    }
  }

  async ignorePricingRules(): Promise<boolean> {
    const posProfileName = this.fyo.singles.POSSettings?.posProfile as string;

    if (posProfileName) {
      const posProfile = await this.fyo.doc.getDoc(
        ModelNameEnum.POSProfile,
        posProfileName
      );

      if (posProfile) {
        return posProfile.ignorePricingRule as boolean;
      }
    }

    return !!this.fyo.singles.POSSettings?.ignorePricingRule;
  }

  async getPricingRuleDocNames(
    item: SalesInvoiceItem,
    sinvDoc: SalesInvoice
  ): Promise<string[]> {
    const docs = (await sinvDoc.fyo.db.getAll(ModelNameEnum.PricingRuleItem, {
      fields: ['parent'],
      filters: {
        item: item.item as string,
        unit: item.unit as string,
      },
    })) as PricingRuleItem[];

    return docs.map((doc) => doc.parent) as string[];
  }

  async getPricingRule(): Promise<ApplicablePricingRules[] | undefined> {
    if (await this.ignorePricingRules()) {
      return;
    }
    if (!this.isSales || !this.items) {
      return;
    }

    const pricingRules: ApplicablePricingRules[] = [];

    for (const item of this.items) {
      if (item.isFreeItem) {
        continue;
      }

      const duplicatePricingRule = this.pricingRuleDetail?.filter(
        (pricingrule: PricingRuleDetail) =>
          pricingrule.referenceItem == item.item
      );

      if (duplicatePricingRule && duplicatePricingRule?.length >= 2) {
        continue;
      }

      const pricingRuleDocNames = await this.getPricingRuleDocNames(
        item,
        this as SalesInvoice
      );

      if (!pricingRuleDocNames.length) {
        continue;
      }

      if (this.coupons?.length) {
        for (const coupon of this.coupons) {
          const couponCodeDatas = await this.fyo.db.getAll(
            ModelNameEnum.CouponCode,
            {
              fields: ['*'],
              filters: {
                name: coupon?.coupons as string,
                isEnabled: true,
              },
            }
          );

          const couponPricingRuleDocNames = couponCodeDatas
            .map((doc) => doc.pricingRule)
            .filter((val) =>
              pricingRuleDocNames.includes(val as string)
            ) as string[];

          if (!couponPricingRuleDocNames.length) {
            continue;
          }

          const filtered = canApplyCouponCode(
            couponCodeDatas[0] as CouponCode,
            this.grandTotal as Money,
            this.date as Date
          );

          if (filtered) {
            pricingRuleDocNames.push(...couponPricingRuleDocNames);
          }
        }
      }

      const pricingRuleDocsForItem = (await this.fyo.db.getAll(
        ModelNameEnum.PricingRule,
        {
          fields: ['*'],
          filters: {
            name: ['in', pricingRuleDocNames],
            isEnabled: true,
          },
          orderBy: 'priority',
          order: 'desc',
        }
      )) as PricingRule[];

      if (
        pricingRuleDocsForItem.length &&
        pricingRuleDocsForItem[0].isCouponCodeBased
      ) {
        if (!this.coupons?.length) {
          continue;
        }

        const data = await Promise.allSettled(
          this.coupons?.map(async (val) => {
            if (!val.coupons) {
              return false;
            }

            const [pricingRule] = (
              await this.fyo.db.getAll(ModelNameEnum.CouponCode, {
                fields: ['pricingRule'],
                filters: {
                  name: val?.coupons,
                },
              })
            ).map((doc) => doc.pricingRule);

            if (!pricingRule) {
              return false;
            }

            if (pricingRuleDocsForItem[0].name === pricingRule) {
              return pricingRule;
            }

            return false;
          })
        );

        const fulfilledData = data
          .filter(
            (result): result is PromiseFulfilledResult<string | false> =>
              result.status === 'fulfilled'
          )
          .map((result) => result.value as string);

        if (!fulfilledData[0] && !fulfilledData.filter((val) => val).length) {
          continue;
        }
      }

      const docItem = await this.fyo.doc.getDoc(ModelNameEnum.Item, item.item);

      const totalAmount = (docItem.rate as Money).mul(item.quantity as number);

      const filtered = filterPricingRules(
        this as SalesInvoice,
        pricingRuleDocsForItem,
        item.quantity as number,
        totalAmount
      );

      if (!filtered || !filtered.length) {
        continue;
      }

      const isPricingRuleHasConflicts = getPricingRulesConflicts(filtered);

      if (isPricingRuleHasConflicts) {
        continue;
      }

      pricingRules.push({
        applyOnItem: item.item as string,
        pricingRule: filtered[0],
      });
    }

    return pricingRules;
  }

  async _validatePricingRule() {
    if (!this.fyo.singles.AccountingSettings?.enablePricingRule) {
      return;
    }

    if (!this.items) {
      return;
    }
    await this.getPricingRule();
  }
}
