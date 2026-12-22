/**
 * How GST treats a supply beyond "within the state or across states":
 * exports and supplies to SEZ units (zero-rated), deemed exports, and
 * reverse charge, where the buyer and not the supplier owes the tax.
 */
import type { Fyo } from 'fyo';
import { ModelNameEnum } from 'models/types';
import countryInfo from '../../fixtures/countryInfo.json';
import rcm from './gst-rules/rcm.json';

export type SupplyType = 'Regular' | 'SEZ' | 'Deemed Export' | 'Export';

/** GST registration types that come with a GSTIN. */
export const registeredGstTypes = [
  'Registered Regular',
  'Registered Composition',
  'SEZ',
];

/** Exports and SEZ supplies: IGST, or no tax under a bond or LUT. */
export function isZeroRated(supplyType: unknown): boolean {
  return supplyType === 'Export' || supplyType === 'SEZ';
}

export interface PartyGst {
  gstType: string;
  gstin: string;
  /** The party's bills are normally under reverse charge */
  reverseCharge: boolean;
}

export async function getPartyGst(
  fyo: Fyo,
  party: string | undefined
): Promise<PartyGst> {
  const none = { gstType: '', gstin: '', reverseCharge: false };
  if (!party || !fyo.getField(ModelNameEnum.Party, 'gstType')) {
    return none;
  }
  const [row] = await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['gstType', 'gstin', 'reverseCharge'],
    filters: { name: party },
  });
  return row
    ? {
        gstType: String(row.gstType ?? ''),
        gstin: String(row.gstin ?? ''),
        reverseCharge: !!row.reverseCharge,
      }
    : none;
}

/** The usual supply type of a sale to this party. */
export function getSupplyTypeFor({ gstType }: PartyGst): SupplyType {
  if (gstType === 'Overseas') {
    return 'Export';
  }
  return gstType === 'SEZ' ? 'SEZ' : 'Regular';
}

/** ISO country code in capitals, as the GST portals use, or ''. */
export function getCountryCode(country: unknown): string {
  const info = countryInfo as Record<string, { code?: string }>;
  return (info[String(country ?? '')]?.code ?? '').toUpperCase();
}

export interface RcmCategory {
  /** HSN/SAC codes start with one of these */
  codes: string[];
  name: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  source: string;
}

/**
 * The notified reverse charge category a purchase from an unregistered
 * supplier may fall in, by HSN/SAC. Some depend on facts Ledra does not know
 * (who the supplier is, what the goods are used for), so it is a reminder,
 * never applied on its own.
 */
export function getRcmCategory(
  hsn: string,
  date: string
): RcmCategory | undefined {
  return (rcm.categories as RcmCategory[]).find(
    ({ codes, effectiveFrom, effectiveTo }) =>
      effectiveFrom <= date &&
      (!effectiveTo || date <= effectiveTo) &&
      codes.some((code) => hsn.startsWith(code))
  );
}
