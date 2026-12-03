import { Fyo } from 'fyo';
import { DocValueMap } from 'fyo/core/types';
import { Action, FiltersMap, ListViewSettings } from 'fyo/model/types';
import { ModelNameEnum } from 'models/types';
import { getDocStatusListColumn, getQuoteActions } from '../../helpers';
import { Invoice } from '../Invoice/Invoice';
import { SalesQuoteItem } from '../SalesQuoteItem/SalesQuoteItem';
import { Defaults } from '../Defaults/Defaults';
import { Doc } from 'fyo/model/doc';
import { Party } from '../Party/Party';

export class SalesQuote extends Invoice {
  items?: SalesQuoteItem[];
  party?: string;
  name?: string;
  referenceType?:
    | ModelNameEnum.SalesInvoice
    | ModelNameEnum.PurchaseInvoice
    | ModelNameEnum.Lead;

  // This is an inherited method and it must keep the async from the parent
  // class
  // eslint-disable-next-line @typescript-eslint/require-await
  async getPosting() {
    return null;
  }

  async getInvoice(): Promise<Invoice | null> {
    if (!this.isSubmitted) {
      return null;
    }

    const schemaName = ModelNameEnum.SalesInvoice;
    const defaults = (this.fyo.singles.Defaults as Defaults) ?? {};
    const terms = defaults.salesInvoiceTerms ?? '';
    const numberSeries = defaults.salesInvoiceNumberSeries ?? undefined;

    const data: DocValueMap = {
      ...this.getValidDict(false, true),
      date: new Date().toISOString(),
      terms,
      numberSeries,
      quote: this.name,
      items: [],
      submitted: false,
    };

    const invoice = this.fyo.doc.getNewDoc(schemaName, data) as Invoice;
    for (const row of this.items ?? []) {
      await invoice.append('items', row.getValidDict(false, true));
    }

    if (!invoice.items?.length) {
      return null;
    }

    return invoice;
  }

  /** A sales order for the whole quote. */
  async getOrder(): Promise<Invoice | null> {
    if (!this.isSubmitted || this.referenceType === ModelNameEnum.Lead) {
      return null;
    }

    const order = this.fyo.doc.getNewDoc(ModelNameEnum.SalesOrder, {
      party: this.party,
      quote: this.name,
      date: new Date().toISOString(),
      priceList: this.priceList,
      currency: this.currency,
      exchangeRate: this.exchangeRate,
      setDiscountAmount: this.setDiscountAmount,
      discountAmount: this.discountAmount,
      discountPercent: this.discountPercent,
      discountAfterTax: this.discountAfterTax,
    }) as Invoice;
    for (const row of this.items ?? []) {
      await order.append('items', {
        item: row.item,
        description: row.description,
        quantity: row.quantity,
        rate: row.rate,
        tax: row.tax,
        hsnCode: row.hsnCode,
        setItemDiscountAmount: row.setItemDiscountAmount,
        itemDiscountAmount: row.itemDiscountAmount,
        itemDiscountPercent: row.itemDiscountPercent,
      });
    }

    return order.items?.length ? order : null;
  }

  static filters: FiltersMap = {
    numberSeries: (doc: Doc) => ({ referenceType: doc.schemaName }),
  };

  async afterSubmit(): Promise<void> {
    await super.afterSubmit();

    if (this.referenceType == ModelNameEnum.Lead) {
      const partyDoc = (await this.loadAndGetLink('party')) as Party;

      await partyDoc.setAndSync('status', 'Quotation');
    }
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        getDocStatusListColumn(),
        'party',
        'date',
        'baseGrandTotal',
      ],
    };
  }

  static getActions(fyo: Fyo): Action[] {
    return getQuoteActions(fyo, ModelNameEnum.SalesQuote);
  }
}
