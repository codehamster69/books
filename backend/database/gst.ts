import type { GstInvoice, GstItem, GstPostedTax } from 'reports/GoodsAndServiceTax/types';
import { ModelNameEnum } from 'models/types';
import type DatabaseCore from './core';

export function getGstInvoices(
  db: DatabaseCore,
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  fromDate?: string,
  toDate?: string
): Promise<GstInvoice[]> {
  if (schemaName !== ModelNameEnum.SalesInvoice && schemaName !== ModelNameEnum.PurchaseInvoice) {
    throw new Error('Expected a sales or purchase invoice');
  }

  const hasField = (field: string) => db.schemaMap[schemaName]!.fields.some(f => f.fieldname === field && !f.computed);
  return db.knex!.transaction(async trx => {
    const eligible = trx({ invoice: schemaName }).where({ 'invoice.submitted': 1, 'invoice.cancelled': 0 });
    if (fromDate) {
      void eligible.where('invoice.date', '>=', fromDate);
    }
    if (toDate) {
      void eligible.where('invoice.date', '<=', toDate);
    }

    const billingAddress = hasField('billingAddress')
      ? trx.raw("coalesce(nullif(invoice.billingAddress, ''), party.address)")
      : 'party.address';
    const headers: Omit<GstInvoice, 'taxes' | 'items'>[] = await eligible.clone()
      .leftJoin('Party as party', 'invoice.party', 'party.name')
      .leftJoin('Address as address', 'address.name', billingAddress)
      .select('invoice.name', 'invoice.date', 'invoice.party', 'invoice.grandTotal', 'invoice.netTotal',
        'invoice.returnAgainst', 'invoice.discountAmount', 'invoice.setDiscountAmount',
        'invoice.discountPercent', 'invoice.discountAfterTax', 'party.gstin',
        'address.pos as addressPos', 'address.state as addressState',
        ...['placeOfSupply', 'pos'].filter(hasField).map(field => `invoice.${field}`))
      .orderBy('invoice.created', 'desc');

    const invoices = new Map<string, GstInvoice>();
    for (const header of headers) {
      invoices.set(header.name, { ...header, taxes: [], items: [] });
    }
    const parents = eligible.select('invoice.name');
    const taxes: GstPostedTax[] = await trx('TaxSummary')
      .whereIn('parent', parents.clone())
      .where(builder => builder.where('parentSchemaName', schemaName).orWhereNull('parentSchemaName').orWhere('parentSchemaName', ''))
      .select('parent', 'account', 'rate', 'amount').orderBy(['parent','idx']);
    for (const tax of taxes) {
      invoices.get(tax.parent)!.taxes.push(tax);
    }

    // Aggregate percentage rates (never currency) before joining so each
    // item appears once, even when its template has multiple tax accounts.
    const rates = trx('TaxDetail').groupBy('parent').select('parent',
      ...['CGST', 'SGST', 'IGST'].map(account =>
        trx.raw('sum(case when account = ? then rate else 0 end) as ??', [account, account])));
    const items: GstItem[] = await trx({ item: `${schemaName}Item` })
      .whereIn('item.parent', parents)
      .leftJoin(rates.as('rates'), 'item.tax', 'rates.parent')
      .select('item.parent','item.amount','item.rate','item.quantity','item.setItemDiscountAmount',
        'item.itemDiscountAmount','item.itemDiscountPercent','rates.CGST','rates.SGST','rates.IGST')
      .orderBy(['item.parent','item.idx']);
    for (const item of items) {
      invoices.get(item.parent)!.items.push(item);
    }
    return Array.from(invoices.values());
  });
}
