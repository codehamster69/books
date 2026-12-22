import { Fyo } from 'fyo';
import { ModelNameEnum } from 'models/types';
import { resolveStateName } from 'regional/in/gst-rules';

/**
 * GST type of a tax template: CGST + SGST (or UTGST) for supplies within the
 * state, IGST for supplies across states. Anything else (cess only, a custom
 * tax) is left alone.
 */
type GstKind = 'intra' | 'inter';

interface TaxInfo {
  name: string;
  kind?: GstKind;
  rate: number;
}

function getKind(accounts: string[]): GstKind | undefined {
  const set = new Set(accounts.map((a) => a.toUpperCase()));
  if (set.size === 1 && set.has('IGST')) {
    return 'inter';
  }
  if (
    set.size === 2 &&
    set.has('CGST') &&
    (set.has('SGST') || set.has('UTGST'))
  ) {
    return 'intra';
  }
  return undefined;
}

async function loadTaxes(fyo: Fyo): Promise<TaxInfo[]> {
  const rows = await fyo.db.getAllRaw('TaxDetail', {
    fields: ['parent', 'account', 'rate'],
  });
  const byTax = new Map<string, { accounts: string[]; rate: number }>();
  for (const row of rows) {
    const entry = byTax.get(row.parent as string) ?? { accounts: [], rate: 0 };
    entry.accounts.push(row.account as string);
    entry.rate += Number(row.rate ?? 0);
    byTax.set(row.parent as string, entry);
  }
  return [...byTax.entries()].map(([name, { accounts, rate }]) => ({
    name,
    kind: getKind(accounts),
    rate: Math.round(rate * 1000) / 1000,
  }));
}

/**
 * The state a party's supplies go to (sales) or come from (purchases): the
 * party's address (its place of supply, else its state), else the state in
 * its GSTIN. The same rule as the printed invoice and the GST returns.
 */
export async function getPartyState(
  fyo: Fyo,
  party: string | undefined
): Promise<string> {
  if (!party || !fyo.schemaMap[ModelNameEnum.Party]) {
    return '';
  }
  const [row] = await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['address', 'gstin'],
    filters: { name: party },
  });
  if (!row) {
    return '';
  }

  let place = '';
  const address = row.address as string | undefined;
  if (address) {
    const fields = ['state'];
    if (fyo.getField(ModelNameEnum.Address, 'pos')) {
      fields.unshift('pos');
    }
    const [values] = await fyo.db.getAllRaw(ModelNameEnum.Address, {
      fields,
      filters: { name: address },
    });
    place =
      resolveStateName(values?.pos) || resolveStateName(values?.state) || '';
  }

  return place || resolveStateName(String(row.gstin ?? '').slice(0, 2));
}

/** The company's state, from its GSTIN. Empty if it has none. */
export async function getCompanyState(fyo: Fyo): Promise<string> {
  const gstin = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  )) as string | null | undefined;
  return resolveStateName(String(gstin ?? '').slice(0, 2));
}

/**
 * Whether a supply to (or from) `place` is inter-state. Undefined when
 * either state is unknown, so nothing is switched on a guess.
 */
export async function isInterState(
  fyo: Fyo,
  place: string | undefined
): Promise<boolean | undefined> {
  const placeState = resolveStateName(place);
  const companyState = await getCompanyState(fyo);
  if (!placeState || !companyState) {
    return undefined;
  }
  return placeState !== companyState;
}

/**
 * The tax template with the same GST rate as `tax`, of the type the supply
 * needs: IGST across states, CGST + SGST within the state. Like Tally and
 * Busy, the item only carries the rate; the type follows the place of
 * supply. Returns `tax` unchanged when it is not a GST template or no
 * matching template exists.
 */
export async function getGstTaxFor(
  fyo: Fyo,
  tax: string | undefined,
  interState: boolean | undefined
): Promise<string | undefined> {
  if (!tax || interState === undefined) {
    return tax;
  }

  const taxes = await loadTaxes(fyo);
  const current = taxes.find((t) => t.name === tax);
  const wanted: GstKind = interState ? 'inter' : 'intra';
  if (!current?.kind || current.kind === wanted) {
    return tax;
  }

  // Setup names templates GST-18 / IGST-18 and Exempt-GST-0 / Exempt-IGST-0.
  const byName = interState
    ? tax.replace(/^(Exempt-)?GST-/, '$1IGST-')
    : tax.replace(/^(Exempt-)?IGST-/, '$1GST-');
  const sameRate = taxes.filter(
    (t) => t.kind === wanted && t.rate === current.rate
  );
  const match =
    sameRate.find((t) => t.name === byName) ??
    sameRate.find((t) => /exempt/i.test(t.name) === /exempt/i.test(tax)) ??
    sameRate[0];
  return match?.name ?? tax;
}

interface GstInvoice {
  fyo: Fyo;
  party?: string;
  placeOfSupply?: string;
  submitted?: boolean;
  cancelled?: boolean;
  /** Whether IGST applies; undefined when it can't be told */
  getInterState(): Promise<boolean | undefined>;
  items?: {
    tax?: string;
    set(fieldname: string, value: string): Promise<boolean>;
  }[];
}

/** Fills the place of supply from the party when the invoice has none. */
export async function setPlaceOfSupply(doc: GstInvoice) {
  if (doc.placeOfSupply === undefined || doc.placeOfSupply === null) {
    doc.placeOfSupply = await getPartyState(doc.fyo, doc.party);
  }
}

/**
 * Switches every line's GST template between CGST + SGST and IGST to match
 * the invoice's place of supply. Submitted invoices are never changed.
 */
export async function applyGstType(doc: GstInvoice) {
  if (doc.submitted || doc.cancelled) {
    return;
  }
  const interState = await doc.getInterState();
  if (interState === undefined) {
    return;
  }
  for (const item of doc.items ?? []) {
    const tax = await getGstTaxFor(doc.fyo, item.tax, interState);
    if (tax && tax !== item.tax) {
      await item.set('tax', tax);
    }
  }
}
