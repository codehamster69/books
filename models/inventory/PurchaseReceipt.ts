import { Action, ListViewSettings } from 'fyo/model/types';
import {
  getStockTransferActions,
  getTransactionStatusColumn,
} from 'models/helpers';
import { PurchaseReceiptItem } from './PurchaseReceiptItem';
import { getLandedCostOf } from './LandedCost';
import { StockTransfer } from './StockTransfer';
import { StockTransferItem } from './StockTransferItem';
import { Fyo, t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { PurchaseInvoice } from 'models/baseModels/PurchaseInvoice/PurchaseInvoice';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { getReturnCostKey } from 'reports/inventory/helpers';

export class PurchaseReceipt extends StockTransfer {
  items?: PurchaseReceiptItem[];

  /** Tax per unit that can't be claimed and so is part of the goods' cost */
  _taxInCost = new Map<string, Money>();

  async beforeSubmit(): Promise<void> {
    let bill = this.backReference;
    if (!bill && this.returnAgainst) {
      bill = (await this.fyo.getValue(
        ModelNameEnum.PurchaseReceipt,
        this.returnAgainst,
        'backReference'
      )) as string | undefined;
    }
    if (bill) {
      const invoice = (await this.fyo.doc.getDoc(
        ModelNameEnum.PurchaseInvoice,
        bill
      )) as PurchaseInvoice;
      this._taxInCost = await invoice.getTaxInStockCost();
    }
    await super.beforeSubmit();
  }

  _getStockRate(row: StockTransferItem): Money {
    const rate = super._getStockRate(row);
    const tax = this._taxInCost.get(getReturnCostKey(row.item, row.batch));
    return tax ? rate.add(tax) : rate;
  }

  async beforeCancel(): Promise<void> {
    const voucher = await getLandedCostOf(this.fyo, this.name!);
    if (voucher) {
      throw new ValidationError(
        t`Landed Cost ${voucher} added to the value of these goods. Cancel that first.`
      );
    }
    await super.beforeCancel();
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        getTransactionStatusColumn(),
        'party',
        'date',
        'grandTotal',
      ],
    };
  }

  static getActions(fyo: Fyo): Action[] {
    return getStockTransferActions(fyo, ModelNameEnum.PurchaseReceipt);
  }
}
