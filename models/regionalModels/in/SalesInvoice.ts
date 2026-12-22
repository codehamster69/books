import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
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
import {
  getPartyGst,
  getSupplyTypeFor,
  isZeroRated,
  SupplyType,
} from 'regional/in/gstSupply';
import { DateTime } from 'luxon';
import { SalesInvoice as BaseSalesInvoice } from 'models/baseModels/SalesInvoice/SalesInvoice';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { ModelNameEnum } from 'models/types';
import { codeStateMap } from 'regional/in';
import { InvoiceItem } from 'models/baseModels/InvoiceItem/InvoiceItem';
import { TaxDetail } from 'models/baseModels/Invoice/Invoice';
import { Money } from 'pesa';
import { computeTcs, getTcsSection, TcsSection } from 'regional/in/tcs-rules';
import { getPanFromGstin } from 'regional/in/tds-rules';

export const DEFAULT_TCS_ACCOUNT = 'TCS Payable';

export interface TcsLineResult {
  section: TcsSection;
  /** Sale value of the goods on this bill, including GST */
  value: number;
  rate: number;
  base: number;
  amount: number;
}

/**
 * A sales invoice that collects TCS on goods listed under section 394(1)
 * (scrap, minerals, liquor, timber, motor vehicles above 10 lakh, ...). The
 * goods come from each item's TCS Goods field. TCS is added to the bill,
 * so the buyer owes it, and credited to the TCS payable account.
 */
export class SalesInvoice extends BaseSalesInvoice {
  tcsSection?: string;
  tcsBase?: Money;
  tcsRate?: number;
  tcsAmount?: Money;

  get dateString(): string {
    const date = this.date as Date | string | undefined;
    if (!date) {
      return DateTime.local().toISODate();
    }
    return date instanceof Date
      ? DateTime.fromJSDate(date).toISODate()
      : String(date).slice(0, 10);
  }

  async getBuyerPan(): Promise<string> {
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

  /**
   * TCS per goods on this bill. Values include each line's GST, as tax is
   * collected on the sale consideration. Bills in another currency (exports)
   * collect none.
   */
  async getTcsLines(): Promise<TcsLineResult[]> {
    if ((this.exchangeRate ?? 1) !== 1) {
      return [];
    }
    const items = (this.items ?? []).filter((row) => row.item);
    if (!items.length) {
      return [];
    }
    const rows = await this.fyo.db.getAllRaw(ModelNameEnum.Item, {
      fields: ['name', 'tcsSection'],
      filters: { name: ['in', items.map((row) => row.item!)] },
    });
    const goodsOf = new Map(
      rows.map((row) => [row.name as string, row.tcsSection as string | null])
    );

    const date = this.dateString;
    const values = new Map<string, { section: TcsSection; value: Money }>();
    for (const row of items) {
      const goods = goodsOf.get(row.item!);
      const section = goods ? getTcsSection(goods, date) : undefined;
      if (!section) {
        continue;
      }
      let value = this.getItemTaxableAmount(row);
      for (const tax of await this.getItemTaxes(row)) {
        value = value.add(tax);
      }
      const entry = values.get(section.id) ?? {
        section,
        value: this.fyo.pesa(0),
      };
      entry.value = entry.value.add(value);
      values.set(section.id, entry);
    }

    const pan = await this.getBuyerPan();
    return [...values.values()].map(({ section, value }) => ({
      section,
      value: value.float,
      ...computeTcs({ section, value: value.float }, pan),
    }));
  }

  /** GST amounts on one line, from its tax template. */
  async getItemTaxes(row: InvoiceItem): Promise<Money[]> {
    if (!row.tax) {
      return [];
    }
    const tax = await this.fyo.doc.getDoc(ModelNameEnum.Tax, row.tax);
    const details = (tax.details ?? []) as TaxDetail[];
    const taxable = this.getItemTaxableAmount(row);
    return details.map((detail) => taxable.mul(detail.rate / 100));
  }

  /**
   * The bill's TCS. One bill holds one kind of TCS goods, because the TCS
   * return reports each bill under a single collection code.
   */
  async getTcs(): Promise<{
    section: string;
    base: Money;
    rate: number;
    amount: Money;
  }> {
    const lines = (await this.getTcsLines()).filter((line) => line.amount);
    if (lines.length > 1) {
      throw new ValidationError(
        t`This bill has more than one kind of TCS goods (${lines
          .map((line) => line.section.label)
          .join(', ')}). Make a separate bill for each.`
      );
    }
    const [line] = lines;
    return {
      section: line?.section.id ?? '',
      base: this.fyo.pesa(line?.base ?? 0),
      rate: line?.rate ?? 0,
      amount: this.fyo.pesa(line?.amount ?? 0),
    };
  }

  async setTcs() {
    const tcs = await this.getTcs();
    await this.setMultiple({
      tcsSection: tcs.section,
      tcsBase: tcs.base,
      tcsRate: tcs.rate,
      tcsAmount: tcs.amount,
    });
  }

  // TCS is added before the bill total is rounded to the rupee.
  async getUnroundedGrandTotal(): Promise<Money> {
    const total = await super.getUnroundedGrandTotal();
    return total.add(this.tcsAmount ?? this.fyo.pesa(0));
  }

  async getTcsAccount(): Promise<string> {
    const account =
      (this.fyo.singles.AccountingSettings?.tcsAccount as string | undefined) ||
      DEFAULT_TCS_ACCOUNT;
    if (await this.fyo.db.exists(ModelNameEnum.Account, account)) {
      return account;
    }
    if (account !== DEFAULT_TCS_ACCOUNT) {
      throw new ValidationError(
        t`TCS payable account ${account} does not exist. Set it in Settings.`
      );
    }

    // First bill with TCS: open the account next to the GST accounts.
    const [group] = await this.fyo.db.getAllRaw(ModelNameEnum.Account, {
      fields: ['name'],
      filters: { name: 'Duties and Taxes', isGroup: true },
    });
    if (!group) {
      throw new ValidationError(
        t`Create a TCS payable account and set it in Settings.`
      );
    }
    await this.fyo.doc
      .getNewDoc(ModelNameEnum.Account, {
        name: DEFAULT_TCS_ACCOUNT,
        rootType: 'Liability',
        parentAccount: group.name,
        accountType: 'Tax',
        isGroup: false,
      })
      .sync();
    return account;
  }

  async beforeSubmit(): Promise<void> {
    await this.setTcs();
    await super.beforeSubmit();
    if (this.tcsAmount && !this.tcsAmount.isZero()) {
      if (this.redeemLoyaltyPoints) {
        // Loyalty settles the bill from its pre-TCS total.
        throw new ValidationError(
          t`Loyalty points cannot be redeemed on a bill that collects TCS.`
        );
      }
      await this.getTcsAccount();
    }
  }

  async postOtherCharges(posting: LedgerPosting): Promise<void> {
    const amount = this.tcsAmount ?? this.fyo.pesa(0);
    if (amount.isZero()) {
      return;
    }

    // The buyer's side already includes TCS through the grand total; the
    // collected tax is owed to the government. A return made from a bill
    // carries negative amounts and reverses it.
    const account = await this.getTcsAccount();
    if (amount.isNegative()) {
      await posting.debit(account, amount.neg());
    } else {
      await posting.credit(account, amount);
    }
  }

  placeOfSupply?: string;
  supplyType?: SupplyType;
  underLut?: boolean;
  shippingBillNo?: string | null;
  shippingBillDate?: Date | null;
  portCode?: string;

  override duplicate(): Doc {
    const doc = super.duplicate() as SalesInvoice;
    // Every consignment has its own shipping bill.
    doc.shippingBillNo = null;
    doc.shippingBillDate = null;
    return doc;
  }

  /** An export or SEZ supply made without charging IGST. */
  get isWithoutTax(): boolean {
    return isZeroRated(this.supplyType) && !!this.underLut;
  }

  /** Exports and SEZ supplies are always inter-state (IGST Act, s.7(5)). */
  async getInterState(): Promise<boolean | undefined> {
    if (isZeroRated(this.supplyType)) {
      return true;
    }
    return await isInterState(this.fyo, this.placeOfSupply);
  }

  async getTaxForPlace(tax: string | undefined): Promise<string | undefined> {
    if (this.isWithoutTax) {
      return '';
    }
    return await getGstTaxFor(this.fyo, tax, await this.getInterState());
  }

  /** Takes GST off every line under an LUT, and puts it back otherwise. */
  async applyLut() {
    if (this.submitted || this.cancelled || this.isReturn) {
      return;
    }
    for (const item of this.items ?? []) {
      if (this.isWithoutTax && item.tax) {
        await item.set('tax', '');
      } else if (!this.isWithoutTax && !item.tax && item.item) {
        const tax = (await item.formulas.tax?.formula?.()) as string | null;
        if (tax) {
          await item.set('tax', tax);
        }
      }
    }
  }

  async change(ch: ChangeArg) {
    await super.change(ch);
    if (
      ['party', 'placeOfSupply', 'supplyType', 'underLut'].includes(ch.changed)
    ) {
      await this.applyLut();
      await applyGstType(this);
    }
  }

  async beforeSync() {
    await super.beforeSync();
    // Lines given a tax explicitly (imports, returns) keep it; lines whose
    // tax comes from the item pick the GST type for this place of supply.
    await setPlaceOfSupply(this);
    if (!this.supplyType) {
      this.supplyType = getSupplyTypeFor(
        await getPartyGst(this.fyo, this.party)
      );
    }
  }

  formulas: FormulaMap = {
    ...this.formulas,
    placeOfSupply: {
      formula: async () => await getPartyState(this.fyo, this.party),
      dependsOn: ['party'],
    },
    supplyType: {
      formula: async () =>
        getSupplyTypeFor(await getPartyGst(this.fyo, this.party)),
      dependsOn: ['party'],
    },
    underLut: {
      // Most exporters file an LUT; untick to charge IGST and claim it back.
      // Not while saving, which would undo an unticked box.
      formula: () =>
        this.isSyncing ? undefined : isZeroRated(this.supplyType),
      dependsOn: ['party', 'supplyType'],
    },
    tcsAmount: {
      formula: async () => {
        if (this.submitted) {
          return;
        }
        try {
          return (await this.getTcs()).amount;
        } catch {
          // Shown on submit; meanwhile the total leaves TCS out.
          return this.fyo.pesa(0);
        }
      },
      dependsOn: [
        'party',
        'date',
        'items',
        'netTotal',
        'taxes',
        'discountAmount',
        'discountPercent',
        'exchangeRate',
      ],
    },
    grandTotal: {
      formula: async () => await this.getGrandTotal(),
      dependsOn: ['loyaltyPoints', 'tcsAmount', 'roundTotal'],
    },
  };

  hidden: HiddenMap = {
    ...this.hidden,
    underLut: () => !isZeroRated(this.supplyType),
    shippingBillNo: () => this.supplyType !== 'Export',
    shippingBillDate: () => this.supplyType !== 'Export',
    portCode: () => this.supplyType !== 'Export',
    tcsSection: () => true,
    tcsBase: () => !this.tcsAmount || this.tcsAmount.isZero(),
    tcsRate: () => !this.tcsAmount || this.tcsAmount.isZero(),
    tcsAmount: () => !this.tcsAmount || this.tcsAmount.isZero(),
  };

  static lists: ListsMap = {
    ...BaseSalesInvoice.lists,
    placeOfSupply: () => Object.values(codeStateMap).sort(),
  };
}
