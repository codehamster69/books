import { Fyo, t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import {
  Action,
  DefaultMap,
  FiltersMap,
  FormulaMap,
  ListViewSettings,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { getDocStatusListColumn, getLedgerLinkAction } from 'models/helpers';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { checkPeriodLock } from 'models/Transactional/periodLock';
import { Transactional } from 'models/Transactional/Transactional';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import {
  getRawStockLedgerEntries,
  getTrackedItems,
} from 'reports/inventory/helpers';
import { getOutwardChange, shareCost } from './costSharing';

/**
 * Freight, insurance, customs duty and other costs of bringing goods in,
 * added to the value of goods already received (AS 2, cost of purchase). The
 * cost was booked to an account before, by a bill or a payment; this moves it
 * from there to stock. The part that belongs to goods that have already left
 * goes to the cost of goods sold.
 */
export class LandedCost extends Transactional {
  distributeBy?: 'Value' | 'Quantity';
  receipts?: Doc[];
  charges?: Doc[];
  items?: Doc[];
  total?: Money;
  stockAmount?: Money;
  soldAmount?: Money;

  getReceiptNames(): string[] {
    return (this.receipts ?? [])
      .map((row) => String(row.purchaseReceipt ?? ''))
      .filter(Boolean);
  }

  getChargesTotal(): Money {
    return (this.charges ?? []).reduce(
      (sum, row) => sum.add((row.amount as Money | undefined) ?? 0),
      this.fyo.pesa(0)
    );
  }

  /** Works out each item's share again from what is in the stock ledger. */
  async setShares() {
    const total = this.getChargesTotal();
    const names = this.getReceiptNames();
    // Services on a receipt have entries too, but no stock value.
    const received = names.length
      ? (
          await getRawStockLedgerEntries(this.fyo, {
            referenceType: ModelNameEnum.PurchaseReceipt,
            referenceName: ['in', names],
          })
        ).filter(({ quantity }) => quantity > 0)
      : [];
    const tracked = await getTrackedItems(
      this.fyo,
      received.map(({ item }) => item)
    );
    const entries = received.filter(({ item }) => tracked.has(item));
    const added = shareCost(
      entries.map(({ rate, quantity }) => ({ rate: Number(rate), quantity })),
      total.float,
      this.distributeBy ?? 'Value'
    );
    const byEntry = new Map(
      entries.map((entry, index) => [String(entry.name), added[index]])
    );
    const sold = this.fyo.pesa(
      (await this.getSoldAmount(byEntry, false)).toFixed(2)
    );
    // Setting a table adds to it.
    this.items = [];
    await this.set(
      'items',
      entries.map((entry, index) => ({
        purchaseReceipt: entry.referenceName,
        item: entry.item,
        quantity: entry.quantity,
        rate: this.fyo.pesa(entry.rate),
        addedRate: this.fyo.pesa(added[index]),
        stockEntry: String(entry.name),
      }))
    );
    await this.set('total', total);
    await this.set('soldAmount', sold);
    await this.set('stockAmount', total.sub(sold));
  }

  /**
   * Extra cost carried by goods that already left. `applied` tells whether
   * the stock ledger has the added cost in it yet.
   */
  async getSoldAmount(added: Map<string, number>, applied: boolean) {
    const items = [
      ...new Set(
        (await this.#getEntries([...added.keys()])).map((e) => e.item)
      ),
    ];
    if (!items.length) {
      return 0;
    }
    const all = await getRawStockLedgerEntries(this.fyo, {
      item: ['in', items],
    });
    return getOutwardChange(
      all.map(({ name, item, location, batch, rate, quantity }) => ({
        name: String(name),
        key: JSON.stringify([item, location, batch ?? '']),
        rate: Number(rate) - (applied ? added.get(String(name)) ?? 0 : 0),
        quantity,
      })),
      added
    );
  }

  async #getEntries(names: string[]) {
    return names.length
      ? await getRawStockLedgerEntries(this.fyo, { name: ['in', names] })
      : [];
  }

  #getAdded(): Map<string, number> {
    return new Map(
      (this.items ?? []).map((row) => [
        String(row.stockEntry),
        (row.addedRate as Money).float,
      ])
    );
  }

  /** Changes the cost the receipts' stock entries carry. */
  async #changeRates(sign: 1 | -1) {
    const entries = new Map(
      (await this.#getEntries([...this.#getAdded().keys()])).map((entry) => [
        String(entry.name),
        entry,
      ])
    );
    for (const row of this.items ?? []) {
      const entry = entries.get(String(row.stockEntry));
      if (!entry) {
        throw new ValidationError(
          t`The stock entry for ${String(row.item)} is missing.`
        );
      }
      await this.fyo.db.update(ModelNameEnum.StockLedgerEntry, {
        name: entry.name,
        rate: this.fyo.pesa(entry.rate).add((row.addedRate as Money).mul(sign)),
      });
    }
  }

  async validatePeriodLock(action: 'submit' | 'cancel') {
    await super.validatePeriodLock(action);
    // The value of stock on the day of the receipt changes too.
    for (const name of this.getReceiptNames()) {
      const date = (await this.fyo.getValue(
        ModelNameEnum.PurchaseReceipt,
        name,
        'date'
      )) as Date;
      await checkPeriodLock(
        this.fyo,
        date,
        t`Purchase Receipt ${name}`,
        action
      );
    }
  }

  async beforeSync() {
    await super.beforeSync();
    if (!this.submitted) {
      await this.setShares();
    }
  }

  async validate() {
    await super.validate();
    if (this.cancelled) {
      return;
    }
    const names = this.getReceiptNames();
    const repeated = names.find((name, i) => names.indexOf(name) !== i);
    if (repeated) {
      throw new ValidationError(t`Receipt ${repeated} is listed twice.`);
    }
    if (
      (this.charges ?? []).some(
        (row) => !(row.amount as Money | undefined)?.isPositive()
      )
    ) {
      throw new ValidationError(t`Every cost must be more than zero.`);
    }
    if (!this.items?.length) {
      throw new ValidationError(
        t`These receipts have no stock items to add the cost to.`
      );
    }
    for (const name of names) {
      const receipt = await this.fyo.doc.getDoc(
        ModelNameEnum.PurchaseReceipt,
        name
      );
      if (!receipt.isSubmitted || receipt.returnAgainst) {
        throw new ValidationError(
          t`${name} is not a posted receipt of goods from a supplier.`
        );
      }
      if (
        new Date(receipt.date as Date).setHours(0, 0, 0, 0) >
        new Date(this.date!).setHours(0, 0, 0, 0)
      ) {
        throw new ValidationError(
          t`Receipt ${name} is dated after this landed cost.`
        );
      }
    }
    await this.#validateBillsOfEntry();
  }

  /** The duty on one bill of entry can go into stock only once (India). */
  async #validateBillsOfEntry() {
    if (!this.fyo.schemaMap[ModelNameEnum.BillOfEntry]) {
      return;
    }
    const { getLandedCostsOf } = await import(
      'models/regionalModels/in/BillOfEntry'
    );
    for (const row of this.charges ?? []) {
      if (!row.billOfEntry) {
        continue;
      }
      const [other] = await getLandedCostsOf(
        this.fyo,
        String(row.billOfEntry),
        String(this.name)
      );
      if (other) {
        throw new ValidationError(
          t`The duty on this bill of entry is already in Landed Cost ${other}.`
        );
      }
    }
  }

  async beforeSubmit() {
    await super.beforeSubmit();
    // Goods may have been sold since the draft was saved.
    await this.setShares();
  }

  async afterSubmit() {
    await super.afterSubmit();
    await this.#changeRates(1);
  }

  async beforeCancel() {
    await super.beforeCancel();
    const sold = await this.getSoldAmount(this.#getAdded(), true);
    if (Math.abs(sold - (this.soldAmount?.float ?? 0)) >= 0.01) {
      throw new ValidationError(
        t`Some of these goods left stock after this cost was added, so it can't be cancelled. Correct it with a journal entry.`
      );
    }
  }

  async afterCancel() {
    await super.afterCancel();
    await this.#changeRates(-1);
  }

  async getPosting() {
    const settings = this.fyo.singles.InventorySettings;
    const stockInHand = settings?.stockInHand as string | undefined;
    const costOfGoodsSold = settings?.costOfGoodsSold as string | undefined;
    if (!stockInHand || !costOfGoodsSold) {
      throw new ValidationError(
        t`Set the Stock In Hand and Cost of Goods Sold accounts in Inventory Settings.`
      );
    }
    const posting = new LedgerPosting(this, this.fyo);
    for (const row of this.charges ?? []) {
      await posting.credit(String(row.account), row.amount as Money);
    }
    if (this.stockAmount?.isPositive()) {
      await posting.debit(stockInHand, this.stockAmount);
    }
    if (this.soldAmount?.isPositive()) {
      await posting.debit(costOfGoodsSold, this.soldAmount);
    }
    return posting;
  }

  formulas: FormulaMap = {
    total: {
      formula: () => this.getChargesTotal(),
      dependsOn: ['charges'],
    },
  };

  static defaults: DefaultMap = { date: () => new Date() };

  static filters: FiltersMap = {};

  static getActions(fyo: Fyo): Action[] {
    return [getLedgerLinkAction(fyo)];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: ['name', getDocStatusListColumn(), 'date', 'total'],
    };
  }
}

/** The posted landed cost voucher that added to this receipt's value, if any. */
export async function getLandedCostOf(
  fyo: Fyo,
  purchaseReceipt: string
): Promise<string | undefined> {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.LandedCostReceipt, {
    fields: ['parent'],
    filters: { purchaseReceipt },
  });
  if (!rows.length) {
    return undefined;
  }
  const [posted] = await fyo.db.getAllRaw(ModelNameEnum.LandedCost, {
    fields: ['name'],
    filters: {
      name: ['in', rows.map((row) => String(row.parent))],
      submitted: true,
      cancelled: false,
    },
  });
  return posted ? String(posted.name) : undefined;
}
