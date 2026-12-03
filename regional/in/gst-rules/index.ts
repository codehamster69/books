import { codeStateMap } from 'regional/in';
import limits from './limits.json';
import meta from './meta.json';
import rates from './rates.json';
import rateSchema from './schema/rates.schema.json';
import stateSchema from './schema/states.schema.json';

export interface GstRate {
  rate: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string;
}

export function getGstRates(): readonly GstRate[] {
  return rates;
}

export function getActiveGstRates(date: string): GstRate[] {
  return getGstRates().filter(
    ({ effectiveFrom, effectiveTo }) =>
      effectiveFrom <= date && (effectiveTo === null || date <= effectiveTo)
  );
}

const stateCodePattern = new RegExp(stateSchema.propertyNames.pattern);

export function getStateName(code: string): string | undefined {
  return stateCodePattern.test(code) ? codeStateMap[code] : undefined;
}

// Older data spells some states differently
const stateAliases: Record<string, string> = { Chattisgarh: 'Chhattisgarh' };

export function getStateCode(name: string): string | undefined {
  const canonical = stateAliases[name] ?? name;
  return Object.keys(codeStateMap).find(
    (code) => codeStateMap[code] === canonical
  );
}

export function resolveStateName(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return getStateName(getStateCode(value) ?? value) ?? '';
}

const datePattern = new RegExp(rateSchema.$defs.date.pattern);

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !datePattern.test(value)) {
    return false;
  }
  const date = new Date(value);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isGstRate(value: unknown): value is GstRate {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) =>
      rateSchema.items.required.includes(key)
    ) &&
    typeof value.rate === 'number' &&
    Number.isFinite(value.rate) &&
    value.rate >= rateSchema.items.properties.rate.minimum &&
    isDate(value.effectiveFrom) &&
    (value.effectiveTo === null || isDate(value.effectiveTo)) &&
    typeof value.note === 'string'
  );
}

/** Returns an empty list when both rule files are valid. */
export function validateGstRules(
  rateData: unknown = rates,
  stateData: unknown = codeStateMap
): string[] {
  const errors: string[] = [];
  const seen: GstRate[] = [];
  if (!Array.isArray(rateData)) {
    errors.push('rates.json must contain an array');
  } else {
    rateData.forEach((entry: unknown, index) => {
      if (!isGstRate(entry)) {
        errors.push(`rates[${index}] does not match the rate schema`);
        return;
      }
      const { rate, effectiveFrom, effectiveTo } = entry;
      if (effectiveTo !== null && effectiveFrom > effectiveTo) {
        errors.push(`rates[${index}] ends before it starts`);
        return;
      }
      if (
        seen.some(
          (prior) =>
            prior.rate === rate &&
            (effectiveTo === null || prior.effectiveFrom <= effectiveTo) &&
            (prior.effectiveTo === null || effectiveFrom <= prior.effectiveTo)
        )
      ) {
        errors.push(`rates[${index}] overlaps an earlier entry for ${rate}%`);
      }
      seen.push(entry);
    });
  }

  if (!isRecord(stateData)) {
    errors.push('states.json must contain an object');
  } else {
    for (const [code, name] of Object.entries(stateData)) {
      if (
        !stateCodePattern.test(code) ||
        typeof name !== 'string' ||
        name.length < stateSchema.additionalProperties.minLength
      ) {
        errors.push(`Invalid state entry for code "${code}"`);
      }
    }
  }
  return errors;
}

export interface GstLimit {
  value: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string;
}

/**
 * Invoice value (as an exact decimal string) above which an inter-state sale
 * to an unregistered buyer is reported in B2CL rather than B2CS, on a date.
 */
export function getB2clThreshold(date: string): string {
  const day = date.slice(0, 10);
  const limit = (limits.b2clInvoiceValue as GstLimit[]).find(
    ({ effectiveFrom, effectiveTo }) =>
      effectiveFrom <= day && (effectiveTo === null || day <= effectiveTo)
  );
  return (limit ?? limits.b2clInvoiceValue[0]).value;
}

export interface ComplianceStatus {
  /** Latest date the GST rules were confirmed against official sources */
  lastReviewed: string;
  daysSinceReview: number;
  staleAfterDays: number;
  isStale: boolean;
}

/**
 * How current the bundled GST rules are. Ledra only learns about new
 * government rules through an update, so once the last review is older than
 * staleAfterDays the app should warn users to update or double check.
 */
export function getComplianceStatus(
  today: string,
  data: { lastReviewed: string; staleAfterDays: number } = meta
): ComplianceStatus {
  const dayMs = 24 * 60 * 60 * 1000;
  const days = Math.floor(
    (Date.parse(today.slice(0, 10)) - Date.parse(data.lastReviewed)) / dayMs
  );
  const daysSinceReview = Number.isFinite(days) ? Math.max(days, 0) : 0;
  return {
    lastReviewed: data.lastReviewed,
    daysSinceReview,
    staleAfterDays: data.staleAfterDays,
    isStale: daysSinceReview > data.staleAfterDays,
  };
}
