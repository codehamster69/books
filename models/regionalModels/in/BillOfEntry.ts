import { Fyo, t } from 'fyo';
import {
  Action,
  FiltersMap,
  FormulaMap,
  ListViewSettings,
  ValidationMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { getDocStatusListColumn, getLedgerLinkAction } from 'models/helpers';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { Transactional } from 'models/Transactional/Transactional';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import {
  customsDutyAccount,
  getOrCreateAccount,
} from 'regional/in/gstAccounts';
import { BillOfEntryItem } from './BillOfEntryItem';

/**
 * Bill of entry for goods bought from abroad: the customs duty and IGST paid
 * to customs. The IGST becomes input tax credit (CGST Rules, rule 36(1)(d));
 * the other duties are a cost, which a Landed Cost can move into stock. The
 * supplier's own bill is a Purchase Invoice without GST.
 */
export class BillOfEntry extends Transactional {
  beNumber?: string;
  portCode?: string;
  supplier?: string;
  purchaseInvoice?: string;
  paidFrom?: string;
  items?: BillOfEntryItem[];
  charges?: Money;
  dutyAccount?: string;
  chargesAccount?: string;

  #sum(value: (item: BillOfEntryItem) => Money | undefined): Money {
    return (this.items ?? []).reduce(
      (sum, item) => sum.add(value(item) ?? 0),
      this.fyo.pesa(0)
    );
  }

  getClaimableIgst(): Money {
    return this.#sum((item) => (item.blockedCredit ? undefined : item.igst));
  }

  /** What the goods cost beyond the supplier's bill */
  getCost(): Money {
    return this.#sum((item) => item.getDuty()).add(
      this.#sum((item) => (item.blockedCredit ? item.igst : undefined))
    );
  }

  getTotal(): Money {
    return this.getClaimableIgst()
      .add(this.getCost())
      .add(this.charges ?? 0);
  }

  async getDutyAccount(): Promise<string> {
    return (
      this.dutyAccount ||
      (await getOrCreateAccount(this.fyo, customsDutyAccount))
    );
  }

  async validate() {
    await super.validate();
    if (!this.items?.length) {
      throw new ValidationError(t`Add the goods on this bill of entry.`);
    }
    for (const item of this.items) {
      const amounts = [
        item.assessableValue,
        item.basicDuty,
        item.surcharge,
        item.otherDuty,
        item.igst,
      ];
      if (amounts.some((amount) => amount?.isNegative())) {
        throw new ValidationError(
          t`Amounts on a bill of entry can't be less than zero.`
        );
      }
    }
    if (this.charges?.isNegative()) {
      throw new ValidationError(
        t`Amounts on a bill of entry can't be less than zero.`
      );
    }
    if (this.charges?.isPositive() && !this.chargesAccount) {
      throw new ValidationError(t`Choose an account for interest and penalty.`);
    }
    if (this.purchaseInvoice) {
      const party = await this.fyo.getValue(
        ModelNameEnum.PurchaseInvoice,
        this.purchaseInvoice,
        'party'
      );
      if (party !== this.supplier) {
        throw new ValidationError(
          t`Bill ${this.purchaseInvoice} is from another supplier.`
        );
      }
    }

    // A number is given once per port in a year.
    const same = await this.fyo.db.getAllRaw(ModelNameEnum.BillOfEntry, {
      fields: ['name', 'date'],
      filters: {
        beNumber: this.beNumber!,
        portCode: this.portCode!,
        cancelled: false,
      },
    });
    const year = new Date(this.date!).getFullYear();
    const copy = same.find(
      (row) =>
        String(row.name) !== String(this.name) &&
        new Date(String(row.date)).getFullYear() === year
    );
    if (copy) {
      throw new ValidationError(
        t`Bill of entry ${this.beNumber!} from ${this
          .portCode!} is already entered.`
      );
    }
  }

  async beforeCancel() {
    await super.beforeCancel();
    const vouchers = await getLandedCostsOf(this.fyo, String(this.name));
    if (vouchers.length) {
      throw new ValidationError(
        t`Its duty was added to stock in Landed Cost ${vouchers[0]}. Cancel that first.`
      );
    }
  }

  async getPosting() {
    const posting = new LedgerPosting(this, this.fyo);
    const total = this.getTotal();
    if (total.isZero()) {
      return null;
    }
    const igst = this.getClaimableIgst();
    if (igst.isPositive()) {
      await posting.debit('IGST', igst);
    }
    const cost = this.getCost();
    if (cost.isPositive()) {
      await posting.debit(await this.getDutyAccount(), cost);
    }
    if (this.charges?.isPositive()) {
      await posting.debit(this.chargesAccount!, this.charges);
    }
    await posting.credit(this.paidFrom!, total);
    return posting;
  }

  /** Receipts of the goods on the supplier's bill, entered before or after it. */
  async getReceipts(): Promise<string[]> {
    if (!this.purchaseInvoice) {
      return [];
    }
    const receipts = await this.fyo.db.getAllRaw(
      ModelNameEnum.PurchaseReceipt,
      {
        fields: ['name', 'returnAgainst'],
        filters: {
          backReference: this.purchaseInvoice,
          submitted: true,
          cancelled: false,
        },
      }
    );
    const names = receipts
      .filter((row) => !row.returnAgainst)
      .map((row) => String(row.name));
    const earlier = (await this.fyo.getValue(
      ModelNameEnum.PurchaseInvoice,
      this.purchaseInvoice,
      'backReference'
    )) as string | undefined;
    return earlier ? [...new Set([...names, earlier])] : names;
  }

  formulas: FormulaMap = {
    supplier: {
      formula: async () =>
        this.purchaseInvoice
          ? ((await this.fyo.getValue(
              ModelNameEnum.PurchaseInvoice,
              this.purchaseInvoice,
              'party'
            )) as string)
          : undefined,
      dependsOn: ['purchaseInvoice'],
    },
    assessableValue: {
      formula: () => this.#sum((item) => item.assessableValue),
      dependsOn: ['items'],
    },
    duty: {
      formula: () => this.#sum((item) => item.getDuty()),
      dependsOn: ['items'],
    },
    igst: {
      formula: () => this.#sum((item) => item.igst),
      dependsOn: ['items'],
    },
    total: {
      formula: () => this.getTotal(),
      dependsOn: ['items', 'charges'],
    },
  };

  validations: ValidationMap = {
    beNumber: (value) => {
      if (value && !/^[0-9]{7}$/.test(String(value))) {
        throw new ValidationError(t`A bill of entry number has 7 digits.`);
      }
    },
    portCode: (value) => {
      if (value && !/^[A-Za-z0-9]{6}$/.test(String(value))) {
        throw new ValidationError(
          t`A port code has 6 letters and digits, such as INNSA1.`
        );
      }
    },
  };

  static filters: FiltersMap = {
    supplier: () => ({ role: ['in', ['Supplier', 'Both']] }),
    purchaseInvoice: () => ({ submitted: true, cancelled: false }),
    paidFrom: () => ({
      rootType: ['in', ['Asset', 'Liability']],
      isGroup: false,
    }),
    dutyAccount: () => ({
      rootType: ['in', ['Expense', 'Asset']],
      isGroup: false,
    }),
    chargesAccount: () => ({ rootType: 'Expense', isGroup: false }),
  };

  static getActions(fyo: Fyo): Action[] {
    return [
      {
        label: t`Landed Cost`,
        group: t`Create`,
        condition: (doc) =>
          doc.isSubmitted &&
          !!fyo.singles.AccountingSettings?.enableInventory &&
          (doc as BillOfEntry).getCost().isPositive(),
        action: async (doc) => {
          const entry = doc as BillOfEntry;
          const voucher = fyo.doc.getNewDoc(ModelNameEnum.LandedCost, {
            date: entry.date,
            receipts: (await entry.getReceipts()).map((purchaseReceipt) => ({
              purchaseReceipt,
            })),
            charges: [
              {
                description: t`Customs duty, bill of entry ${entry.beNumber!}`,
                account: await entry.getDutyAccount(),
                amount: entry.getCost(),
                billOfEntry: entry.name,
              },
            ],
          });
          const { routeTo } = await import('src/utils/ui');
          await routeTo(`/edit/${voucher.schemaName}/${voucher.name!}`);
        },
      },
      getLedgerLinkAction(fyo),
    ];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'beNumber',
        getDocStatusListColumn(),
        'date',
        'portCode',
        'supplier',
        'total',
      ],
    };
  }
}

/** Posted landed cost vouchers that already took this bill of entry's duty. */
export async function getLandedCostsOf(
  fyo: Fyo,
  billOfEntry: string,
  except?: string
): Promise<string[]> {
  const charges = await fyo.db.getAllRaw(ModelNameEnum.LandedCostCharge, {
    fields: ['parent'],
    filters: { billOfEntry },
  });
  const parents = charges
    .map((row) => String(row.parent))
    .filter((name) => name !== except);
  if (!parents.length) {
    return [];
  }
  const posted = await fyo.db.getAllRaw(ModelNameEnum.LandedCost, {
    fields: ['name'],
    filters: {
      name: ['in', parents],
      submitted: true,
      cancelled: false,
    },
  });
  return posted.map((row) => String(row.name));
}
