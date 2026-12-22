import { Fyo } from 'fyo';
import { DocValue } from 'fyo/core/types';
import { Doc } from 'fyo/model/doc';
import {
  Action,
  FiltersMap,
  FormulaMap,
  HiddenMap,
  ListViewSettings,
  ReadOnlyMap,
  ValidationMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { Money } from 'pesa';
import { AccountRootTypeEnum, AccountTypeEnum } from '../Account/types';

interface UOMConversionItem {
  name: string;
  uom: string;
  conversionFactor: number;
}

/**
 * The tax template this business already uses most for the same HSN/SAC
 * code, else for the same 4-digit heading. The GST portal publishes no
 * machine-readable rate per code, so the user's own items are the most
 * reliable guide; with no history nothing is suggested.
 */
export async function suggestTaxForHsn(
  item: Doc,
  code: string
): Promise<string | null> {
  const digits = code.replace(/\D/g, '');
  if (digits.length < 4) {
    return null;
  }
  const tries: unknown[] = [digits, ['like', `${digits.slice(0, 4)}%`]];
  for (const hsnCode of tries) {
    const rows = await item.fyo.db.getAllRaw('Item', {
      fields: ['name', 'tax'],
      filters: { hsnCode: hsnCode as string },
    });
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row.name !== item.name && typeof row.tax === 'string' && row.tax) {
        counts.set(row.tax, (counts.get(row.tax) ?? 0) + 1);
      }
    }
    const best = [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    )[0];
    if (best) {
      return best[0];
    }
  }
  return null;
}

export class Item extends Doc {
  itemCode?: string;
  trackItem?: boolean;
  reorderLevel?: number;
  reorderQuantity?: number;
  itemType?: 'Product' | 'Service';
  for?: 'Purchases' | 'Sales' | 'Both';
  hasBatch?: boolean;
  batchSeries?: string;
  itemGroup?: string;
  hsnCode?: number | string;
  hsnDescription?: string;
  tax?: string;
  hasSerialNumber?: boolean;
  serialNumberSeries?: string;
  uomConversions: UOMConversionItem[] = [];

  formulas: FormulaMap = {
    incomeAccount: {
      formula: async () => {
        let accountName = 'Service';
        if (this.itemType === 'Product') {
          accountName = 'Sales';
        }

        const accountExists = await this.fyo.db.exists('Account', accountName);
        return accountExists ? accountName : '';
      },
      dependsOn: ['itemType'],
    },
    expenseAccount: {
      formula: async () => {
        if (this.trackItem) {
          return this.fyo.singles.InventorySettings
            ?.stockReceivedButNotBilled as string;
        }

        const cogs = await this.fyo.db.getAllRaw('Account', {
          filters: {
            accountType: AccountTypeEnum['Cost of Goods Sold'],
          },
        });

        if (cogs.length === 0) {
          return '';
        } else {
          return cogs[0].name as string;
        }
      },
      dependsOn: ['itemType', 'trackItem'],
    },
    hsnCode: {
      formula: async () => {
        if (!this.itemGroup) {
          return '';
        }

        const itemGroupDoc = await this.fyo.doc.getDoc(
          'ItemGroup',
          this.itemGroup
        );
        return itemGroupDoc?.hsnCode as string;
      },
      dependsOn: ['itemGroup'],
    },
    hsnDescription: {
      formula: async () => {
        const code = String(this.hsnCode ?? '').trim();
        if (!code) {
          return '';
        }
        const { getHsnEntry, readableHsnDescription } = await import(
          'regional/in/hsn'
        );
        const entry = await getHsnEntry(code);
        return entry ? readableHsnDescription(entry.description) : '';
      },
      dependsOn: ['hsnCode'],
    },
    tax: {
      formula: async () => {
        if (this.tax || !this.hsnCode) {
          return;
        }
        return (
          (await suggestTaxForHsn(this, String(this.hsnCode))) ?? undefined
        );
      },
      dependsOn: ['hsnCode'],
    },
  };

  async beforeSync(): Promise<void> {
    await super.beforeSync();
    const latestByUom = new Map<string, UOMConversionItem>();

    this.uomConversions.forEach((item) => {
      if (item.conversionFactor > 0) {
        latestByUom.set(item.uom, item);
      }
    });

    this.uomConversions = Array.from(latestByUom.values());

    if (this.serialNumberSeries && this.hasSerialNumber) {
      const series = this.serialNumberSeries.trim();
      if (series && !series.endsWith('-')) {
        this.serialNumberSeries = series + '-';
      }
    }

    if (this.batchSeries && this.hasBatch) {
      const series = this.batchSeries.trim();
      if (series && !series.endsWith('-')) {
        this.batchSeries = series + '-';
      }
    }
  }

  async afterSync(): Promise<void> {
    await super.afterSync();

    if (this.hasSerialNumber && this.serialNumberSeries) {
      const seriesName = this.serialNumberSeries?.trim();

      if (!seriesName) {
        return;
      }

      const exists = await this.fyo.db.exists('SerialNumberSeries', seriesName);

      if (!exists) {
        await this.fyo.doc
          .getNewDoc('SerialNumberSeries', {
            name: seriesName,
            start: 1001,
            padZeros: 4,
            current: 1001,
          })
          .sync();
      }
    }

    if (this.hasBatch && this.batchSeries) {
      const seriesName = this.batchSeries?.trim();

      if (!seriesName) {
        return;
      }

      const exists = await this.fyo.db.exists('BatchSeries', seriesName);

      if (!exists) {
        await this.fyo.doc
          .getNewDoc('BatchSeries', {
            name: seriesName,
            start: 1001,
            padZeros: 4,
            current: 1001,
          })
          .sync();
      }
    }
  }

  static filters: FiltersMap = {
    incomeAccount: () => ({
      isGroup: false,
      rootType: AccountRootTypeEnum.Income,
    }),
    expenseAccount: (doc) => ({
      isGroup: false,
      rootType: doc.trackItem
        ? AccountRootTypeEnum.Liability
        : AccountRootTypeEnum.Expense,
    }),
  };

  validations: ValidationMap = {
    barcode: (value: DocValue) => {
      if (value && !(value as string).match(/^\d{12}$/)) {
        throw new ValidationError(
          this.fyo.t`Barcode must be exactly 12 digits.`
        );
      }
    },
    rate: (value: DocValue) => {
      if ((value as Money).isNegative()) {
        throw new ValidationError(this.fyo.t`Rate can't be negative.`);
      }
    },
    reorderLevel: (value: DocValue) => {
      if ((value as number) < 0) {
        throw new ValidationError(this.fyo.t`Reorder Level can't be negative.`);
      }
    },
    reorderQuantity: (value: DocValue) => {
      if ((value as number) < 0) {
        throw new ValidationError(
          this.fyo.t`Reorder Quantity can't be negative.`
        );
      }
    },
    hsnCode: (value: DocValue) => {
      if (value && !(value as string).match(/^\d{4,8}$/)) {
        throw new ValidationError(this.fyo.t`Invalid HSN Code.`);
      }
    },
    serialNumberSeries: (value: DocValue) => {
      if (!value) {
        return;
      }

      const series = (value as string).trim();
      const invalidChars = /[/\=\?\&\%]/;

      if (invalidChars.test(series)) {
        throw new ValidationError(
          this.fyo
            .t`Serial Number Series cannot contain the following characters: /, ?, &, =, %`
        );
      }
    },
    batchSeries: (value: DocValue) => {
      if (!value) {
        return;
      }

      const series = (value as string).trim();
      const invalidChars = /[/\=\?\&\%]/;

      if (invalidChars.test(series)) {
        throw new ValidationError(
          this.fyo
            .t`Batch Series cannot contain the following characters: /, ?, &, =, %`
        );
      }
    },
  };

  static getActions(fyo: Fyo): Action[] {
    return [
      {
        group: fyo.t`Create`,
        label: fyo.t`Sales Invoice`,
        condition: (doc) => !doc.notInserted && doc.for !== 'Purchases',
        action: async (doc, router) => {
          const invoice = fyo.doc.getNewDoc('SalesInvoice');
          await invoice.append('items', {
            item: doc.name as string,
            rate: doc.rate as Money,
            tax: doc.tax as string,
          });
          await router.push(`/edit/SalesInvoice/${invoice.name!}`);
        },
      },
      {
        group: fyo.t`Create`,
        label: fyo.t`Purchase Invoice`,
        condition: (doc) => !doc.notInserted && doc.for !== 'Sales',
        action: async (doc, router) => {
          const invoice = fyo.doc.getNewDoc('PurchaseInvoice');
          await invoice.append('items', {
            item: doc.name as string,
            rate: doc.rate as Money,
            tax: doc.tax as string,
          });
          await router.push(`/edit/PurchaseInvoice/${invoice.name!}`);
        },
      },
    ];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: ['name', 'unit', 'tax', 'rate'],
    };
  }

  hidden: HiddenMap = {
    hsnDescription: () => !this.hsnDescription,
    trackItem: () =>
      !this.fyo.singles.AccountingSettings?.enableInventory ||
      this.itemType !== 'Product' ||
      (this.inserted && !this.trackItem),
    reorderLevel: () => !this.trackItem,
    reorderQuantity: () => !this.trackItem,
    barcode: () => !this.fyo.singles.InventorySettings?.enableBarcodes,
    hasBatch: () => !this.fyo.singles.InventorySettings?.enableBatches,
    hasSerialNumber: () =>
      !(
        this.fyo.singles.InventorySettings?.enableSerialNumber && this.trackItem
      ),
    serialNumberSeries: () => !this.hasSerialNumber,
    batchSeries: () => !this.hasBatch,
    uomConversions: () =>
      !this.fyo.singles.InventorySettings?.enableUomConversions,
    itemGroup: () => !this.fyo.singles.AccountingSettings?.enableitemGroup,
  };

  readOnly: ReadOnlyMap = {
    unit: () => this.inserted,
    itemType: () => this.inserted,
    trackItem: () => this.inserted,
    hasBatch: () => this.inserted,
    hasSerialNumber: () => this.inserted,
  };
}
