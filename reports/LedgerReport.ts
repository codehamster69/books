import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { ModelNameEnum } from 'models/types';
import { Report } from 'reports/Report';
import { LedgerEntry, RawLedgerEntry } from 'reports/types';
import { QueryFilter } from 'utils/db/types';
import { unitsFromDecimal, unitsToNumber } from 'utils/exactMoney';
import { safeParseInt } from 'utils/index';
import getCommonExportActions from './commonExporter';

export abstract class LedgerReport extends Report {
  static get title(): string {
    return t`General Ledger`;
  }

  static reportName = 'general-ledger';

  _rawData: LedgerEntry[] = [];
  shouldRefresh = false;

  constructor(fyo: Fyo) {
    super(fyo);
    this._setObservers();
  }

  _setObservers() {
    const listener = () => (this.shouldRefresh = true);

    this.fyo.doc.observer.on(
      `sync:${ModelNameEnum.AccountingLedgerEntry}`,
      listener
    );

    this.fyo.doc.observer.on(
      `delete:${ModelNameEnum.AccountingLedgerEntry}`,
      listener
    );
  }

  _parseEntries(entries: RawLedgerEntry[]): LedgerEntry[] {
    return entries.map((entry) => {
      const debitUnits = absUnits(entry.debit);
      const creditUnits = absUnits(entry.credit);
      return {
        name: safeParseInt(entry.name),
        account: entry.account,
        date: new Date(entry.date),
        debit: unitsToNumber(debitUnits),
        credit: unitsToNumber(creditUnits),
        debitUnits,
        creditUnits,
        balance: 0,
        referenceType: entry.referenceType,
        referenceName: entry.referenceName,
        party: entry.party,
        reverted: Boolean(entry.reverted),
        reverts: entry.reverts,
      };
    });
  }

  abstract _getQueryFilters(): QueryFilter | Promise<QueryFilter>;

  getActions(): Action[] {
    return getCommonExportActions(this);
  }
}

function absUnits(value: unknown): bigint {
  const units = unitsFromDecimal(
    value === null || value === undefined ? null : String(value)
  );
  return units < 0n ? -units : units;
}
