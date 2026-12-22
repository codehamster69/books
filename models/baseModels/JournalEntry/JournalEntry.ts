import { Fyo, t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import {
  Action,
  DefaultMap,
  FiltersMap,
  HiddenMap,
  ListViewSettings,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import {
  getDocStatus,
  getLedgerLinkAction,
  getMakeRecurringAction,
  getNumberSeries,
  getStatusText,
  statusColor,
} from 'models/helpers';
import { Transactional } from 'models/Transactional/Transactional';
import { Money } from 'pesa';
import { LedgerPosting } from '../../Transactional/LedgerPosting';
import { getPostedDepreciation } from '../FixedAsset/data';

export class JournalEntry extends Transactional {
  accounts?: Doc[];
  recurringVoucher?: string;
  recurringDate?: Date | null;
  /** Set on the entry that posts a year's depreciation: the year's start */
  depreciationYear?: string;

  async validate() {
    await super.validate();
    if (!this.depreciationYear || this.isCancelled) {
      return;
    }
    const posted = await getPostedDepreciation(this.fyo);
    const other = posted.get(this.depreciationYear);
    if (other && other !== this.name) {
      throw new ValidationError(
        t`Depreciation for this year is already posted in ${other}.`
      );
    }
  }

  override duplicate(): Doc {
    const doc = super.duplicate() as JournalEntry;
    // A copy made by hand does not belong to a recurring schedule, nor is it
    // the year's depreciation posting.
    doc.recurringVoucher = undefined;
    doc.recurringDate = null;
    doc.depreciationYear = undefined;
    return doc;
  }

  async getPosting() {
    const posting: LedgerPosting = new LedgerPosting(this, this.fyo);

    for (const row of this.accounts ?? []) {
      const debit = row.debit as Money;
      const credit = row.credit as Money;
      const account = row.account as string;
      const costCenter = (row.costCenter as string | undefined) ?? '';

      if (!debit.isZero()) {
        await posting.debit(account, debit, costCenter);
      } else if (!credit.isZero()) {
        await posting.credit(account, credit, costCenter);
      }
    }

    return posting;
  }

  hidden: HiddenMap = {
    referenceNumber: () =>
      !(this.referenceNumber || !(this.isSubmitted || this.isCancelled)),
    referenceDate: () =>
      !(this.referenceDate || !(this.isSubmitted || this.isCancelled)),
    userRemark: () =>
      !(this.userRemark || !(this.isSubmitted || this.isCancelled)),
    attachment: () =>
      !(this.attachment || !(this.isSubmitted || this.isCancelled)),
  };

  static defaults: DefaultMap = {
    numberSeries: (doc) => getNumberSeries(doc.schemaName, doc.fyo),
    date: () => new Date(),
  };

  static filters: FiltersMap = {
    numberSeries: () => ({ referenceType: 'JournalEntry' }),
  };

  static getActions(fyo: Fyo): Action[] {
    return [getLedgerLinkAction(fyo), getMakeRecurringAction(fyo)];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        {
          label: t`Status`,
          fieldname: 'status',
          fieldtype: 'Select',
          render(doc) {
            const status = getDocStatus(doc);
            const color = statusColor[status] ?? 'gray';
            const label = getStatusText(status);

            return {
              template: `<Badge class="text-xs" color="${color}">${label}</Badge>`,
            };
          },
        },
        'date',
        'entryType',
        'referenceNumber',
      ],
    };
  }
}
