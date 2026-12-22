import { FormulaMap } from 'fyo/model/types';
import { PurchaseInvoiceItem as BasePurchaseInvoiceItem } from 'models/baseModels/PurchaseInvoiceItem/PurchaseInvoiceItem';
import { ModelNameEnum } from 'models/types';
import { getPartyGst } from 'regional/in/gstSupply';

export class PurchaseInvoiceItem extends BasePurchaseInvoiceItem {
  /** GST on this line can't be claimed (CGST Act, s.17(5)); it is a cost */
  blockedCredit?: boolean;

  /**
   * Goods from abroad: customs collects the IGST on the bill of entry, the
   * supplier's bill has none. Services from abroad stay under reverse charge.
   */
  async isImportedGoods(): Promise<boolean> {
    if (!this.item || String(this.hsnCode ?? '').startsWith('99')) {
      return false;
    }
    const party = this.parentdoc?.party as string | undefined;
    if ((await getPartyGst(this.fyo, party)).gstType !== 'Overseas') {
      return false;
    }
    const itemType = await this.fyo.getValue(
      ModelNameEnum.Item,
      this.item,
      'itemType'
    );
    return itemType !== 'Service';
  }

  async getTaxForPlace(tax: string | undefined): Promise<string | undefined> {
    if (await this.isImportedGoods()) {
      return '';
    }
    return await super.getTaxForPlace(tax);
  }

  /** After the supplier changes: imported goods lose their GST, others get it. */
  async refreshTax() {
    if (!this.item) {
      return;
    }
    if (await this.isImportedGoods()) {
      if (this.tax) {
        await this.set('tax', '');
      }
    } else if (!this.tax) {
      const tax = (await this.formulas.tax?.formula?.()) as string | undefined;
      if (tax) {
        await this.set('tax', tax);
      }
    }
  }

  formulas: FormulaMap = {
    ...this.formulas,
    blockedCredit: {
      // A composition dealer gets no credit on anything (s.10(4)).
      formula: () =>
        !!this.blockedCredit ||
        !!this.fyo.singles.AccountingSettings?.compositionCategory,
      dependsOn: ['item'],
    },
  };
}
