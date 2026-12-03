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

export interface PendingDeduction {
  bill: string;
  party: string;
  tdsSection: string;
  tds: Money;
}

export interface ChallanDetails {
  challan: string;
  date: string;
  bsrCode: string;
  challanNumber: string;
}

/** The deposit date, BSR code and serial of the challan that covers each bill. */
export async function getChallanByBill(
  fyo: Fyo,
  exceptChallan?: string
): Promise<Map<string, ChallanDetails>> {
  const challans = await fyo.db.getAllRaw(ModelNameEnum.TdsChallan, {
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

  const items = await fyo.db.getAllRaw(ModelNameEnum.TdsChallanItem, {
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

/** TDS deducted on posted bills up to a date and not yet in a challan. */
export async function getPendingTdsDeductions(
  fyo: Fyo,
  upTo: string,
  exceptChallan?: string
): Promise<PendingDeduction[]> {
  const deposited = await getChallanByBill(fyo, exceptChallan);
  const bills = await fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
    fields: ['name', 'party', 'tdsSection', 'tdsAmount'],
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
        fyo.pesa((row.tdsAmount as string) || 0).isPositive()
    )
    .map((row) => ({
      bill: String(row.name),
      party: String(row.party),
      tdsSection: String(row.tdsSection ?? ''),
      tds: fyo.pesa(row.tdsAmount as string),
    }));
}

/**
 * Deposit of TDS with the government (challan ITNS 281). It covers the
 * deductions on chosen bills, plus any interest or late fee, and posts
 * TDS payable (and the interest account) against the bank or cash account.
 */
export class TdsChallan extends Transactional {
  deductedUpTo?: Date | string;
  depositAccount?: string;
  bsrCode?: string;
  challanNumber?: string;
  cin?: string;
  deductions?: Doc[];
  tdsAmount?: Money;
  interest?: Money;
  fee?: Money;
  interestAccount?: string;
  total?: Money;

  get tdsAccount(): string {
    return (
      (this.fyo.singles.AccountingSettings?.tdsAccount as string | undefined) ||
      'TDS'
    );
  }

  getDeductionsTotal(): Money {
    return (this.deductions ?? []).reduce(
      (sum, row) => sum.add((row.tds as Money | undefined) ?? 0),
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
    if (!this.deductions?.length) {
      throw new ValidationError(t`Add the deductions this challan pays.`);
    }

    const bills = this.deductions.map((row) => String(row.bill));
    const repeated = bills.find((bill, index) => bills.indexOf(bill) !== index);
    if (repeated) {
      throw new ValidationError(t`Bill ${repeated} is listed twice.`);
    }

    const deposited = await getChallanByBill(this.fyo, this.name);
    for (const row of this.deductions) {
      const bill = String(row.bill);
      const other = deposited.get(bill);
      if (other) {
        throw new ValidationError(
          t`TDS on bill ${bill} is already paid by challan ${other.challan}.`
        );
      }
      const [raw] = await this.fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
        fields: ['tdsAmount', 'submitted', 'cancelled'],
        filters: { name: bill },
      });
      const tds = this.fyo.pesa((raw?.tdsAmount as string) || 0);
      if (!raw || !raw.submitted || raw.cancelled || !tds.isPositive()) {
        throw new ValidationError(
          t`Bill ${bill} is not a posted bill with TDS deducted.`
        );
      }
      if (!tds.eq((row.tds as Money | undefined) ?? 0)) {
        throw new ValidationError(
          t`TDS on bill ${bill} is ${this.fyo.format(tds, 'Currency')}.`
        );
      }
    }

    if (this.getCharges().isPositive() && !this.interestAccount) {
      throw new ValidationError(t`Choose an account for interest and fee.`);
    }
  }

  async getPosting() {
    const posting = new LedgerPosting(this, this.fyo);
    await posting.debit(this.tdsAccount, this.getDeductionsTotal());
    const charges = this.getCharges();
    if (charges.isPositive()) {
      await posting.debit(this.interestAccount!, charges);
    }
    await posting.credit(
      this.depositAccount!,
      this.getDeductionsTotal().add(charges)
    );
    return posting;
  }

  formulas: FormulaMap = {
    deductions: {
      formula: async () => {
        if (this.submitted || !this.deductedUpTo) {
          return;
        }
        const upTo =
          this.deductedUpTo instanceof Date
            ? DateTime.fromJSDate(this.deductedUpTo).toISODate()
            : String(this.deductedUpTo).slice(0, 10);
        const pending = await getPendingTdsDeductions(
          this.fyo,
          upTo,
          this.name
        );
        return pending.map((row) => ({ ...row }));
      },
      dependsOn: ['deductedUpTo'],
    },
    tdsAmount: {
      formula: () => this.getDeductionsTotal(),
      dependsOn: ['deductions'],
    },
    total: {
      formula: () => this.getDeductionsTotal().add(this.getCharges()),
      dependsOn: ['deductions', 'interest', 'fee'],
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
