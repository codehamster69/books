/**
 * CMP-08, the quarterly statement of a composition taxpayer, worked out from
 * the books. Composition sellers issue bills of supply without GST and pay
 * a flat rate on turnover instead (CGST Rules, rule 7):
 *
 * - manufacturers: 1% of turnover in the state
 * - traders: 1% of turnover of taxable supplies (exempt supplies left out)
 * - restaurants: 5% of turnover
 * - service providers under section 10(2A): 6% of turnover
 *
 * Half of it is CGST and half SGST/UTGST. CMP-08 is filed online on the GST
 * portal (there is no offline tool), so this gives the figures to type in.
 * Tax on purchases under reverse charge is owed at the normal rates on top,
 * and a composition taxpayer gets no credit for it.
 */
import type { Fyo } from 'fyo';
import { Invoice, TaxDetail } from 'models/baseModels/Invoice/Invoice';
import { GSTR1 } from './GSTR1';
import { getInwardTotals, Gstr9Amounts } from './gstr9';

export type CompositionCategory =
  | 'Manufacturer'
  | 'Trader'
  | 'Restaurant'
  | 'Services';

/**
 * What a trader says about sales without a GST rate on the bill. Composition
 * bills carry no GST, so the books can't tell taxable from exempt goods.
 */
export type UnsetSales = 'taxable' | 'exempt';

export const compositionRates: Record<CompositionCategory, number> = {
  Manufacturer: 1,
  Trader: 1,
  Restaurant: 5,
  Services: 6,
};

export interface Cmp08Data {
  fromDate: string;
  toDate: string;
  category: CompositionCategory;
  /** Percent, CGST and SGST together */
  rate: number;
  /** Table 3, row 1: outward supplies including exempt */
  outward: number;
  /** Part of outward the rate applies to */
  taxedTurnover: number;
  exempt: number;
  /** Sales by a trader with no GST set, and how many bills they are on */
  unset: number;
  unsetBills: number;
  cgst: number;
  sgst: number;
  /** Table 3, row 2: purchases under reverse charge */
  reverseCharge: Gstr9Amounts;
  total: number;
}

const round = (value: number) => Math.round(value * 100) / 100 || 0;

/** `YYYY-MM-DD` first and last day of a quarter of a financial year */
export function getCmp08Quarter(year: number, quarter: 1 | 2 | 3 | 4) {
  const startMonth = 4 + (quarter - 1) * 3;
  const y = startMonth > 12 ? year + 1 : year;
  const m = ((startMonth - 1) % 12) + 1;
  const last = new Date(Date.UTC(y, m + 2, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    fromDate: `${y}-${pad(m)}-01`,
    toDate: `${y}-${pad(m + 2)}-${pad(last)}`,
  };
}

export async function getCmp08Data(
  fyo: Fyo,
  {
    unsetSales,
    ...options
  }: {
    fromDate: string;
    toDate: string;
    category: CompositionCategory;
    /** Counted as taxable until chosen, so that tax is not understated */
    unsetSales?: UnsetSales;
  }
): Promise<Cmp08Data> {
  const report = new GSTR1(fyo);
  report.fromDate = options.fromDate;
  report.toDate = options.toDate;
  const docs = (await report.loadInvoiceDocs()) as Invoice[];

  let outward = 0;
  let exempt = 0;
  let unset = 0;
  const unsetBills = new Set<string>();
  // The others pay on their whole turnover, exempt sales included.
  const isTrader = options.category === 'Trader';
  for (const doc of docs) {
    for (const item of doc.items ?? []) {
      const value = doc.getItemTaxableAmount(item).float;
      let kind = '';
      if (item.tax) {
        const tax = await doc.getTax(item.tax);
        for (const { account } of (tax.details ?? []) as TaxDetail[]) {
          if (['Exempt', 'Nil Rated', 'Non GST'].includes(account ?? '')) {
            kind = account!;
          }
        }
      }
      // Non-GST supplies are not part of turnover for the composition tax.
      if (kind === 'Non GST') {
        continue;
      }
      outward += value;
      if (!item.tax && isTrader) {
        unset += value;
        unsetBills.add(doc.name!);
      }
      if (kind || (!item.tax && isTrader && unsetSales === 'exempt')) {
        exempt += value;
      }
    }
  }

  const rate = compositionRates[options.category];
  const taxedTurnover = round(isTrader ? outward - exempt : outward);
  const half = round((taxedTurnover * rate) / 200);
  const { reverseCharge } = await getInwardTotals(
    fyo,
    options.fromDate,
    options.toDate
  );
  return {
    ...options,
    rate,
    outward: round(outward),
    taxedTurnover,
    exempt: round(exempt),
    unset: round(unset),
    unsetBills: unsetBills.size,
    cgst: half,
    sgst: half,
    reverseCharge,
    total: round(
      half * 2 + reverseCharge.iamt + reverseCharge.camt + reverseCharge.samt
    ),
  };
}
