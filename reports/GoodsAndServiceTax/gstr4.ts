/**
 * GSTR-4, the yearly return of a composition taxpayer, from the books. The
 * JSON and the grouping follow the GSTN "GSTR-4 (Annual) Offline Tool" v4.2:
 *
 * - 4A / 4B: purchases from registered suppliers without / with reverse
 *   charge, one row per supplier GSTIN and place of supply, one line per rate.
 * - 4C: purchases from unregistered suppliers, per PAN (may be blank), reverse
 *   charge flag and place of supply. Without reverse charge the tool takes
 *   only the value: no rate, tax or supply type.
 * - 4D: import of services (overseas supplier, reverse charge), IGST only.
 * - The tool accepts only the company's own state as place of supply in 4A to
 *   4D, and accepts minus figures (when more was returned than bought).
 * - 5 is the CMP-08 summary. The portal fills it, so it is not in the JSON.
 * - 6: outward supplies at 0, 1, 2, 5, 6 and 40%, all six always written.
 *   Reverse charge purchases in Table 6 are worked out from 4B to 4D by the
 *   tool and the portal, so they are not in the JSON either.
 */
import type { Fyo } from 'fyo';
import { t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import {
  Cmp08Data,
  CompositionCategory,
  compositionRates,
  getCmp08Data,
  getCmp08Quarter,
  UnsetSales,
} from './cmp08';
import { GSTR2 } from './GSTR2';
import { getGstr1Lines, loadItems } from './gstr1Json';

export const GSTR4_JSON_VERSION = '4.2';

/** Rates the tool offers in Tables 4A to 4D. */
const inwardRates = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
/** Rates of the outward rows of Table 6. */
export const outwardRates = [0, 1, 2, 5, 6, 40];

export interface Gstr4Amounts {
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
}

export interface Gstr4Item extends Gstr4Amounts {
  rt: number;
}

/** 4A and 4B */
export interface Gstr4Registered {
  ctin: string;
  pos: string;
  itms: Gstr4Item[];
}

/** 4C */
export interface Gstr4Unregistered {
  cpan: string;
  rchrg: 'Y' | 'N';
  pos: string;
  /** Empty without reverse charge */
  sply_ty: 'INTER' | 'INTRA' | '';
  itms: Gstr4Item[];
}

export interface Gstr4Data {
  /** First year of the financial year, e.g. 2025 for 2025-26 */
  year: number;
  category: CompositionCategory;
  b2bor: Gstr4Registered[];
  b2br: Gstr4Registered[];
  b2bur: Gstr4Unregistered[];
  /** 4D, one line per rate; place of supply is the company's state */
  imps: Gstr4Item[];
  pos: string;
  /** Table 5: the four CMP-08 quarters added up */
  cmp08: { outward: number; cgst: number; sgst: number } & {
    reverseCharge: Gstr4Amounts;
  };
  /** Table 6, outward rows: central and state tax as the tool computes them */
  outward: { rt: number; txval: number; camt: number; samt: number }[];
  /** Table 6, reverse charge rows from 4B to 4D */
  inward: Gstr4Item[];
  /** Things to check before filing */
  notes: string[];
  /** Things the tool refuses, so no file is written until they are fixed */
  blockers: string[];
}

type Heads = Record<keyof Gstr4Amounts, Money>;
type Rates = Map<number, Heads>;

const keys = ['txval', 'iamt', 'camt', 'samt', 'csamt'] as const;
const number = (money: Money) => Number(money.round(2)) || 0;

function addTo(rates: Rates, rt: number, values: Partial<Heads>, zero: Money) {
  const heads = rates.get(rt) ?? {
    txval: zero,
    iamt: zero,
    camt: zero,
    samt: zero,
    csamt: zero,
  };
  for (const key of keys) {
    heads[key] = heads[key].add(values[key] ?? zero);
  }
  rates.set(rt, heads);
}

/** One line per rate; rates that net to nothing are dropped. */
function toItems(rates: Rates): Gstr4Item[] {
  return [...rates.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rt, heads]) => ({
      txval: number(heads.txval),
      rt,
      iamt: number(heads.iamt),
      camt: number(heads.camt),
      samt: number(heads.samt),
      csamt: number(heads.csamt),
    }))
    .filter((item) => keys.some((key) => item[key] !== 0));
}

/** Groups in a fixed order, without the ones that net to nothing. */
function toRows<T>(groups: Map<string, { head: T; rates: Rates }>) {
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, { head, rates }]) => ({ ...head, itms: toItems(rates) }))
    .filter((row) => row.itms.length);
}

function group<T>(
  groups: Map<string, { head: T; rates: Rates }>,
  key: string,
  head: T
) {
  const found = groups.get(key) ?? { head, rates: new Map() as Rates };
  groups.set(key, found);
  return found.rates;
}

export function getCompositionCategory(
  fyo: Fyo
): CompositionCategory | undefined {
  const category = fyo.singles.AccountingSettings?.compositionCategory as
    | CompositionCategory
    | undefined;
  return category && category in compositionRates ? category : undefined;
}

async function getInward(
  fyo: Fyo,
  fromDate: string,
  toDate: string,
  gstin: string | null
) {
  const report = new GSTR2(fyo);
  report.fromDate = fromDate;
  report.toDate = toDate;
  const docs = (await report.loadInvoiceDocs()) as Invoice[];
  const items = await loadItems(
    fyo,
    docs.flatMap((doc) => (doc.items ?? []).map((item) => item.item ?? ''))
  );
  const services = new Set(
    (
      await fyo.db.getAllRaw(ModelNameEnum.Item, {
        fields: ['name'],
        filters: { itemType: 'Service' },
      })
    ).map((row) => String(row.name))
  );
  const pans = new Map(
    (
      await fyo.db.getAllRaw(ModelNameEnum.Party, { fields: ['name', 'pan'] })
    ).map((row) => [
      String(row.name),
      String(row.pan ?? '')
        .trim()
        .toUpperCase(),
    ])
  );

  const zero = fyo.pesa(0);
  const home = gstin?.slice(0, 2) ?? '';
  type Reg = Omit<Gstr4Registered, 'itms'>;
  type Unreg = Omit<Gstr4Unregistered, 'itms'>;
  const b2bor = new Map<string, { head: Reg; rates: Rates }>();
  const b2br = new Map<string, { head: Reg; rates: Rates }>();
  const b2bur = new Map<string, { head: Unreg; rates: Rates }>();
  const imps: Rates = new Map();
  const reverse: Rates = new Map();
  const notes = new Set<string>();
  const blockers = new Set<string>();

  for (const doc of docs) {
    const row = report.getGstrRowFromDoc(doc, gstin);
    const isRcm = row.reverseCharge === 'Y';
    const isAbroad = report._partyMap.get(doc.party!)?.gstType === 'Overseas';
    const supplierState = report._partyMap.get(doc.party!)?.gstin?.slice(0, 2);
    const lines = await getGstr1Lines(fyo, doc, items);
    for (const [index, line] of lines.entries()) {
      const name = doc.items![index].item ?? '';
      if (line.kind === 'nonGst') {
        notes.add(
          t`Purchases of goods outside GST, such as petrol or alcohol, are left out of Table 4.`
        );
        continue;
      }

      const isService = services.has(name) || line.hsn.startsWith('99');
      if (isAbroad && !isService) {
        notes.add(
          t`Goods bought from abroad are left out. Table 4D is only for services.`
        );
        continue;
      }
      if (isAbroad && !isRcm) {
        notes.add(
          t`${doc.name!} is a service from abroad without reverse charge, so it is left out. Check the bill.`
        );
        continue;
      }

      const values = {
        txval: line.taxable,
        iamt: line.igst,
        camt: line.cgst,
        samt: line.sgst,
      };
      // Without reverse charge an unregistered supplier's row is value only.
      const plain = !row.gstin && !isRcm;
      const rate = plain ? 0 : line.rate;
      if (!inwardRates.includes(rate)) {
        blockers.add(
          t`${doc.name!} uses a GST rate of ${rate}%, which GSTR-4 does not accept.`
        );
      }
      if (isRcm) {
        addTo(reverse, rate, values, zero);
      }

      if (isAbroad) {
        if (!line.cgst.isZero() || !line.sgst.isZero()) {
          blockers.add(
            t`${doc.name!} is an import of service, so it must be charged IGST and not CGST and SGST.`
          );
        }
        addTo(imps, rate, { txval: line.taxable, iamt: line.igst }, zero);
      } else if (row.gstin) {
        const groups = isRcm ? b2br : b2bor;
        const head = { ctin: row.gstin.toUpperCase(), pos: home };
        addTo(group(groups, head.ctin, head), rate, values, zero);
      } else {
        let cpan = pans.get(doc.party!) ?? '';
        if (cpan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cpan)) {
          notes.add(
            t`The PAN of ${doc.party!} is not valid, so it is left blank.`
          );
          cpan = '';
        }
        const inter = !line.igst.isZero()
          ? true
          : !line.cgst.isZero() || !line.sgst.isZero()
          ? false
          : !!supplierState && supplierState !== home;
        const sply_ty = plain ? '' : inter ? 'INTER' : 'INTRA';
        const head: Unreg = {
          cpan,
          rchrg: isRcm ? 'Y' : 'N',
          pos: home,
          sply_ty,
        };
        const key = `${head.rchrg} ${cpan}`;
        const rates = group(b2bur, key, head);
        if (b2bur.get(key)!.head.sply_ty !== sply_ty) {
          blockers.add(
            cpan
              ? t`PAN ${cpan} has reverse charge purchases both within the state and from another state. GSTR-4 accepts only one of the two for a PAN.`
              : t`Unregistered suppliers without a PAN have reverse charge purchases both within the state and from another state. Add the PAN to these suppliers.`
          );
        }
        addTo(rates, rate, plain ? { txval: line.taxable } : values, zero);
      }
    }
  }

  return {
    b2bor: toRows(b2bor) as Gstr4Registered[],
    b2br: toRows(b2br) as Gstr4Registered[],
    b2bur: toRows(b2bur) as Gstr4Unregistered[],
    imps: toItems(imps),
    inward: toItems(reverse),
    pos: home,
    notes: [...notes],
    blockers: [...blockers],
  };
}

/** Asks a trader what the sales without a GST rate are */
export function getUnsetSalesNote(fyo: Fyo, amount: number, bills: number) {
  const money = fyo.format(fyo.pesa(amount), 'Currency');
  return t`Sales of ${money} on ${bills} bills have no GST rate set. Choose above whether they are taxable or exempt. Until then they count as taxable.`;
}

export async function getGstr4Data(
  fyo: Fyo,
  year: number,
  unsetSales?: UnsetSales
): Promise<Gstr4Data> {
  const category = getCompositionCategory(fyo);
  if (!category) {
    throw new ValidationError(
      t`Choose your composition category in Settings (GST) first.`
    );
  }
  const gstin = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  )) as string | null;

  const quarters: Cmp08Data[] = [];
  for (const quarter of [1, 2, 3, 4] as const) {
    quarters.push(
      await getCmp08Data(fyo, {
        ...getCmp08Quarter(year, quarter),
        category,
        unsetSales,
      })
    );
  }
  const sum = (get: (data: Cmp08Data) => number) =>
    number(
      quarters.reduce((total, q) => total.add(fyo.pesa(get(q))), fyo.pesa(0))
    );
  const cmp08 = {
    outward: sum((q) => q.outward),
    cgst: sum((q) => q.cgst),
    sgst: sum((q) => q.sgst),
    reverseCharge: {
      txval: sum((q) => q.reverseCharge.txval),
      iamt: sum((q) => q.reverseCharge.iamt),
      camt: sum((q) => q.reverseCharge.camt),
      samt: sum((q) => q.reverseCharge.samt),
      csamt: 0,
    },
  };

  const rate = compositionRates[category];
  const taxed = sum((q) => q.taxedTurnover);
  // Only traders have turnover the rate does not apply to.
  const untaxed = number(fyo.pesa(cmp08.outward).sub(taxed));
  const outward = outwardRates.map((rt) => {
    const txval = rt === rate ? taxed : rt === 0 ? untaxed : 0;
    const half = number(fyo.pesa(txval).percent(rt / 2));
    return { rt, txval, camt: half, samt: half };
  });

  const { fromDate } = getCmp08Quarter(year, 1);
  const { toDate } = getCmp08Quarter(year, 4);
  const { notes, blockers, ...inward } = await getInward(
    fyo,
    fromDate,
    toDate,
    gstin
  );

  const unset = sum((q) => q.unset);
  if (unset && !unsetSales) {
    blockers.push(
      getUnsetSalesNote(
        fyo,
        unset,
        quarters.reduce((n, q) => n + q.unsetBills, 0)
      )
    );
  }

  const tax = outward.find((row) => row.rt === rate)!;
  if (Math.abs(tax.camt - cmp08.cgst) >= 1) {
    notes.push(
      t`Tax in Table 6 differs from your four CMP-08 quarters. Check the quarters before filing.`
    );
  }
  const rows = [
    ...inward.b2bor,
    ...inward.b2br,
    ...inward.b2bur,
    { itms: inward.imps },
  ];
  if (
    rows.some((row) => row.itms.some((item) => item.txval < 0)) ||
    outward.some((row) => row.txval < 0)
  ) {
    notes.push(
      t`Some figures are below zero because returns are more than purchases or sales. The GSTN tool allows this, but check them.`
    );
  }

  return { year, category, ...inward, cmp08, outward, notes, blockers };
}

/** The file the GSTN offline tool v4.2 writes, to upload on the portal. */
export function buildGstr4Json(data: Gstr4Data, gstin: string): string {
  const b2bur = data.b2bur.map(({ cpan, rchrg, pos, sply_ty, itms }) => ({
    ...(cpan ? { cpan } : {}),
    rchrg,
    pos,
    ...(sply_ty ? { sply_ty } : {}),
    itms,
  }));
  const imps = data.imps.map(({ txval, rt, iamt, csamt }) => ({
    txval,
    rt,
    iamt,
    csamt,
  }));
  return JSON.stringify({
    gstin,
    fp: `03${data.year + 1}`,
    version: GSTR4_JSON_VERSION,
    ...(data.b2bor.length ? { b2bor: data.b2bor } : {}),
    ...(data.b2br.length ? { b2br: data.b2br } : {}),
    ...(b2bur.length ? { b2bur } : {}),
    ...(imps.length ? { imps: [{ pos: data.pos, itms: imps }] } : {}),
    outsupply: data.outward.map(({ rt, txval }) => ({ rt, txval })),
  });
}
