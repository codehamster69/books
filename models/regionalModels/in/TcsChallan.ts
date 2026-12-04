import { Fyo, t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import {
  FiltersMap,
  FormulaMap,
  ListViewSettings,
  ValidationMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { getDocStatusListColumn } from 'models/helpers';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { Transactional } from 'models/Transactional/Transactional';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { DEFAULT_TCS_ACCOUNT } from './SalesInvoice';
import type { ChallanDetails } from './TdsChallan';

export interface PendingCollection {
  bill: string;
  party: string;
  tcsSection: string;
  tcs: Money;
}

/** The deposit date, BSR code and serial of the challan that covers each bill. */
export async function getTcsChallanByBill(
  fyo: Fyo,
  exceptChallan?: string
): Promise<Map<string, ChallanDetails>> {
  const challans = await fyo.db.getAllRaw(ModelNameEnum.TcsChallan, {
    fields: ['name', 'date', 'bsrCode', 'challanNumber'],
    filters: { submitted: true, cancelled: false },
  });
  const byName = new Map(
    challans
      .filter((row) => String(row.name) !== exceptChallan)
      .map((row) => [String(row.name), row])
  );
  const byBill = new Map<string, ChallanDetails>();
  if (!byName.size) {
    return byBill;
  }

  const items = await fyo.db.getAllRaw(ModelNameEnum.TcsChallanItem, {
    fields: ['parent', 'bill'],
    filters: { parent: ['in', [...byName.keys()]] },
  });
  for (const item of items) {
    const challan = byName.get(String(item.parent))!;
    byBill.set(String(item.bill), {
      challan: String(challan.name),
      date: String(challan.date).slice(0, 10),
      bsrCode: String(challan.bsrCode ?? ''),
      challanNumber: String(challan.challanNumber ?? ''),
    });
  }
  return byBill;
}

/**
 * TCS on posted sales bills up to a date and not yet in a challan. Returns
 * carry negative TCS and reduce what is paid.
 */
export async function getPendingTcsCollections(
  fyo: Fyo,
  upTo: string,
  exceptChallan?: string
): Promise<PendingCollection[]> {
  const deposited = await getTcsChallanByBill(fyo, exceptChallan);
  const bills = await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
    fields: ['name', 'party', 'tcsSection', 'tcsAmount'],
    filters: {
      submitted: true,
      cancelled: false,
      date: ['<', DateTime.fromISO(upTo).plus({ days: 1 }).toISODate()],
    },
    orderBy: 'date',
    order: 'asc',
  });
  return bills
    .filter(
      (row) =>
        !deposited.has(String(row.name)) &&
        !fyo.pesa((row.tcsAmount as string) || 0).isZero()
    )
    .map((row) => ({
      bill: String(row.name),
      party: String(row.party),
      tcsSection: String(row.tcsSection ?? ''),
      tcs: fyo.pesa(row.tcsAmount as string),
    }));
}

/**
 * Deposit of TCS with the government (challan ITNS 281). It covers the
 * collections on chosen sales bills (less returns), plus any interest or
 * late fee, and posts TCS payable (and the interest account) against the
 * bank or cash account.
 */
export class TcsChallan extends Transactional {
  collectedUpTo?: Date | string;
  depositAccount?: string;
  bsrCode?: string;
  challanNumber?: string;
  cin?: string;
  collections?: Doc[];
  tcsAmount?: Money;
  interest?: Money;
  fee?: Money;
  interestAccount?: string;
  total?: Money;

  get tcsAccount(): string {
    return (
      (this.fyo.singles.AccountingSettings?.tcsAccount as string | undefined) ||
      DEFAULT_TCS_ACCOUNT
    );
  }

  getCollectionsTotal(): Money {
    return (this.collections ?? []).reduce(
      (sum, row) => sum.add((row.tcs as Money | undefined) ?? 0),
      this.fyo.pesa(0)
    );
  }

  getCharges(): Money {
    return (this.interest ?? this.fyo.pesa(0)).add(
      this.fee ?? this.fyo.pesa(0)
    );
  }

  async validate() {
    await super.validate();
    if (!this.collections?.length) {
      throw new ValidationError(t`Add the collections this challan pays.`);
    }

    const bills = this.collections.map((row) => String(row.bill));
    const repeated = bills.find((bill, index) => bills.indexOf(bill) !== index);
    if (repeated) {
      throw new ValidationError(t`Bill ${repeated} is listed twice.`);
    }

    const deposited = await getTcsChallanByBill(this.fyo, this.name);
    for (const row of this.collections) {
      const bill = String(row.bill);
      const other = deposited.get(bill);
      if (other) {
        throw new ValidationError(
          t`TCS on bill ${bill} is already paid by challan ${other.challan}.`
        );
      }
      const [raw] = await this.fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
        fields: ['tcsAmount', 'submitted', 'cancelled'],
        filters: { name: bill },
      });
      const tcs = this.fyo.pesa((raw?.tcsAmount as string) || 0);
      if (!raw || !raw.submitted || raw.cancelled || tcs.isZero()) {
        throw new ValidationError(
          t`Bill ${bill} is not a posted sales bill with TCS collected.`
        );
      }
      if (!tcs.eq((row.tcs as Money | undefined) ?? 0)) {
        throw new ValidationError(
          t`TCS on bill ${bill} is ${this.fyo.format(tcs, 'Currency')}.`
        );
      }
    }

    if (!this.getCollectionsTotal().isPositive()) {
      throw new ValidationError(
        t`Returns cancel out the TCS on these bills, so there is nothing to pay.`
      );
    }
    if (this.getCharges().isPositive() && !this.interestAccount) {
      throw new ValidationError(t`Choose an account for interest and fee.`);
    }
  }

  async getPosting() {
    const posting = new LedgerPosting(this, this.fyo);
    await posting.debit(this.tcsAccount, this.getCollectionsTotal());
    const charges = this.getCharges();
    if (charges.isPositive()) {
      await posting.debit(this.interestAccount!, charges);
    }
    await posting.credit(
      this.depositAccount!,
      this.getCollectionsTotal().add(charges)
    );
    return posting;
  }

  formulas: FormulaMap = {
    collections: {
      formula: async () => {
        if (this.submitted || !this.collectedUpTo) {
          return;
        }
        const upTo =
          this.collectedUpTo instanceof Date
            ? DateTime.fromJSDate(this.collectedUpTo).toISODate()
            : String(this.collectedUpTo).slice(0, 10);
        const pending = await getPendingTcsCollections(
          this.fyo,
          upTo,
          this.name
        );
        return pending.map((row) => ({ ...row }));
      },
      dependsOn: ['collectedUpTo'],
    },
    tcsAmount: {
      formula: () => this.getCollectionsTotal(),
      dependsOn: ['collections'],
    },
    total: {
      formula: () => this.getCollectionsTotal().add(this.getCharges()),
      dependsOn: ['collections', 'interest', 'fee'],
    },
  };

  validations: ValidationMap = {
    bsrCode: (value) => {
      if (value && !/^[0-9]{7}$/.test(String(value))) {
        throw new ValidationError(t`BSR code has 7 digits.`);
      }
    },
    challanNumber: (value) => {
      if (value && !/^[0-9]{5}$/.test(String(value))) {
        throw new ValidationError(t`Challan serial number has 5 digits.`);
      }
    },
  };

  static filters: FiltersMap = {
    depositAccount: () => ({
      accountType: ['in', ['Bank', 'Cash']],
      isGroup: false,
    }),
    interestAccount: () => ({ rootType: 'Expense', isGroup: false }),
  };

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        getDocStatusListColumn(),
        'date',
        'challanNumber',
        'total',
      ],
    };
  }
}
