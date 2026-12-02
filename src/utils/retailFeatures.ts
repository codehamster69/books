import type { Fyo } from 'fyo';
import { ModelNameEnum } from 'models/types';

const retailSchemas = new Set<string>([
  ModelNameEnum.POSSettings,
  ModelNameEnum.POSProfile,
  ModelNameEnum.POSOpeningShift,
  ModelNameEnum.POSClosingShift,
  ModelNameEnum.CouponCode,
  ModelNameEnum.AppliedCouponCodes,
  ModelNameEnum.LoyaltyProgram,
  ModelNameEnum.LoyaltyPointEntry,
  ModelNameEnum.CollectionRulesItems,
  ModelNameEnum.PricingRule,
  ModelNameEnum.PricingRuleItem,
  ModelNameEnum.PricingRuleDetail,
  ModelNameEnum.Lead,
]);

export function showRetailFeatures(fyo: Fyo) {
  return !!fyo.singles.AccountingSettings?.showRetailFeatures;
}

export function canOpenPointOfSale(fyo: Fyo) {
  return (
    showRetailFeatures(fyo) &&
    !!fyo.singles.InventorySettings?.enablePointOfSale
  );
}

export function isRetailSchema(schemaName: unknown) {
  return typeof schemaName === 'string' && retailSchemas.has(schemaName);
}
