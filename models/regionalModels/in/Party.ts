import { t } from 'fyo';
import {
  ChangeArg,
  FormulaMap,
  HiddenMap,
  ListsMap,
  ValidationMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import {
  getPanFromGstin,
  getTdsSectionOptions,
  isValidPan,
} from 'regional/in/tds-rules';
import { Party as BaseParty } from 'models/baseModels/Party/Party';
import { GSTType } from './types';
import {
  checkGstin,
  GstinDetails,
  lookupGstin,
  normalizeGstin,
} from 'regional/in/gstin';
import { getStateName, resolveStateName } from 'regional/in/gst-rules';
import { registeredGstTypes } from 'regional/in/gstSupply';
import { ModelNameEnum } from 'models/types';
import { PartyRole } from 'models/baseModels/Party/types';

export class Party extends BaseParty {
  gstin?: string;
  gstLegalName?: string;
  gstStatus?: string;
  role?: PartyRole;
  gstType?: GSTType;
  pan?: string;
  tdsSection?: string;
  msmeType?: string;
  udyamNumber?: string;
  msmeTrader?: boolean;
  msmePaymentDays?: number;
  loyaltyProgram?: string;

  get isGstRegistered() {
    return registeredGstTypes.includes(this.gstType ?? '');
  }

  get isMsme() {
    return (
      this.role !== 'Customer' &&
      !!this.msmeType &&
      this.msmeType !== 'Not MSME'
    );
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async beforeSync() {
    const gstin = this.get('gstin') as string | undefined;
    const gstType = this.get('gstType') as GSTType;

    if (gstin && !registeredGstTypes.includes(gstType)) {
      this.gstin = '';
      this.gstLegalName = '';
      this.gstStatus = '';
    } else if (gstin) {
      this.gstin = normalizeGstin(gstin);
    }

    if (this.pan) {
      this.pan = this.pan.trim().toUpperCase();
    }
    if (this.udyamNumber) {
      this.udyamNumber = this.udyamNumber.trim().toUpperCase();
    }
  }

  formulas: FormulaMap = {
    ...this.formulas,
    pan: {
      formula: () => {
        if (this.pan) {
          return;
        }
        return getPanFromGstin(this.gstin ?? '') || undefined;
      },
      dependsOn: ['gstin'],
    },
  };

  /** The lookup that is running, so tests and callers can wait for it. */
  gstLookup?: Promise<void>;

  async change(ch: ChangeArg) {
    await super.change(ch);
    if (ch.changed !== 'gstin') {
      return;
    }
    if (!this.gstin) {
      await this.set({ gstLegalName: '', gstStatus: '' });
      return;
    }
    const check = checkGstin(this.gstin);
    if (check.ok) {
      // Not awaited: a slow network must not hold up typing.
      this.gstLookup = this.fetchGstDetails().catch(() => undefined);
    } else {
      // Flagged, not refused, like Tally: imports and older records may
      // hold one, and the GST reports list them too.
      await this.set({
        gstLegalName: '',
        gstStatus: check.suggestion
          ? t`Looks wrong: ${check.reason}. Did you mean ${check.suggestion}?`
          : t`Looks wrong: ${check.reason}.`,
      });
    }
  }

  /**
   * Fills the registered name, status and address from the GST system, the
   * way Tally does on entering a GSTIN. Never overwrites a name or address
   * already typed in. Offline, the GSTIN keeps its offline checks only.
   */
  async fetchGstDetails(): Promise<void> {
    const gstin = normalizeGstin(this.gstin);
    if (!checkGstin(gstin).ok) {
      return;
    }
    const result = await lookupGstin(gstin);
    if (normalizeGstin(this.gstin) !== gstin) {
      return; // edited again while the answer was on its way
    }
    if ('error' in result) {
      await this.set('gstStatus', t`Not checked online: ${result.error}`);
      return;
    }
    if (!result.found) {
      await this.set('gstLegalName', '');
      await this.set('gstStatus', t`Not found on the GST portal`);
      return;
    }
    await this.applyGstDetails(result.details);
  }

  async applyGstDetails(details: GstinDetails) {
    const checked = details.checkedAt.slice(0, 10);
    await this.set({
      gstLegalName: details.legalName,
      gstStatus: details.status
        ? t`${details.status} (checked ${checked})`
        : t`Checked ${checked}`,
    });
    const unnamed =
      !this.name || this.fyo.doc.isTemporaryName(this.name, this.schema);
    if (this.notInserted && unnamed) {
      const name = details.tradeName || details.legalName;
      if (name) {
        await this.set('name', name);
      }
    }
    if (!this.get('address') && details.address.line1) {
      const address = await this.#addressFor(details);
      if (address) {
        await this.set('address', address);
      }
    }
  }

  async #addressFor(details: GstinDetails): Promise<string | undefined> {
    const name = details.gstin;
    if (await this.fyo.db.exists(ModelNameEnum.Address, name)) {
      return name;
    }
    const { line1, line2, city, state, pincode } = details.address;
    const doc = this.fyo.doc.getNewDoc(ModelNameEnum.Address, {
      name,
      addressLine1: line1,
      addressLine2: line2,
      city: city || state,
      state: resolveStateName(state) || getStateName(details.gstin.slice(0, 2)),
      postalCode: pincode,
      country: 'India',
    });
    try {
      await doc.sync();
      return name;
    } catch {
      return undefined;
    }
  }

  validations: ValidationMap = {
    ...this.validations,
    udyamNumber: (value) => {
      const udyam = String(value ?? '').trim();
      if (udyam && !/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/i.test(udyam)) {
        throw new ValidationError(
          t`Udyam Number ${udyam} must look like UDYAM-XX-00-0000000.`
        );
      }
    },
    msmePaymentDays: (value) => {
      if (Number(value ?? 0) < 0) {
        throw new ValidationError(t`Agreed payment days cannot be negative.`);
      }
    },
    pan: (value) => {
      if (value && !isValidPan(String(value))) {
        throw new ValidationError(
          t`PAN ${String(value)} must be 5 letters, 4 digits and a letter.`
        );
      }
    },
  };

  static lists: ListsMap = {
    ...BaseParty.lists,
    tdsSection: () => getTdsSectionOptions(),
  };

  hidden: HiddenMap = {
    salesPerson: () => this.role === 'Supplier',
    gstin: () => !this.isGstRegistered,
    gstLegalName: () => !this.isGstRegistered || !this.gstLegalName,
    gstStatus: () => !this.isGstRegistered || !this.gstStatus,
    reverseCharge: () => this.role === 'Customer',
    loyaltyProgram: () => {
      if (!this.fyo.singles.AccountingSettings?.enableLoyaltyProgram) {
        return true;
      }
      return this.role === 'Supplier';
    },
    loyaltyPoints: () => !this.loyaltyProgram || this.role === 'Supplier',
    msmeType: () => this.role === 'Customer',
    udyamNumber: () => !this.isMsme,
    msmeTrader: () => !this.isMsme,
    msmePaymentDays: () => !this.isMsme,
  };
}
