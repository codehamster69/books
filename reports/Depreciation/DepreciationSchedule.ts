import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import {
  getDepreciationSchedule,
  postDepreciation,
} from 'models/baseModels/FixedAsset/posting';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { YearColumn, YearReport } from './YearReport';

/**
 * The fixed asset register for one financial year of the company: cost,
 * depreciation and net book value per asset, with the action that posts the
 * year's depreciation.
 */
export class DepreciationSchedule extends YearReport {
  static get title(): string {
    return t`Depreciation Schedule`;
  }

  static reportName = 'depreciation-schedule';

  columnList: YearColumn[] = [
    ['asset', t`Asset`, 'Data', 1.6],
    ['openingCost', t`Opening Cost`, 'Currency', 1.1],
    ['additions', t`Additions`, 'Currency', 1.1],
    ['disposals', t`Disposals`, 'Currency', 1.1],
    ['closingCost', t`Closing Cost`, 'Currency', 1.1],
    ['openingAccumulated', t`Opening Depreciation`, 'Currency', 1.1],
    ['depreciation', t`For the Year`, 'Currency', 1.1],
    ['removedOnSale', t`Removed on Sale`, 'Currency', 1.1],
    ['closingAccumulated', t`Closing Depreciation`, 'Currency', 1.1],
    ['netBookValue', t`Net Book Value`, 'Currency', 1.1],
  ];

  constructor(fyo: Fyo) {
    super(fyo);
    const start = fyo.singles.AccountingSettings?.fiscalYearStart;
    if (start) {
      this.startMonth = new Date(start as Date).getMonth() + 1;
    }
  }

  getActions(): Action[] {
    return [
      {
        group: t`Post`,
        label: t`Post Depreciation`,
        type: 'primary',
        action: async () => await this.post(),
      },
      ...getCommonExportActions(this),
    ];
  }

  async post() {
    const { showDialog, showToast } = await import('src/utils/interactive');
    const confirmed = await showDialog({
      title: t`Post depreciation?`,
      detail: t`One journal entry dated the last day of the year will be submitted. Cancel that entry to undo it.`,
      type: 'warning',
      buttons: [
        { label: t`Yes`, action: () => true, isPrimary: true },
        { label: t`No`, action: () => false, isEscape: true },
      ],
    });
    if (!confirmed) {
      return;
    }

    try {
      const name = await postDepreciation(this.fyo, Number(this.financialYear));
      showToast({ type: 'success', message: t`Posted in ${name}.` });
    } catch (error) {
      await showDialog({
        title: t`Depreciation not posted`,
        detail: (error as Error).message,
        type: 'error',
      });
    }
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const lines = await getDepreciationSchedule(
        this.fyo,
        Number(this.financialYear)
      );
      this.reportData = lines.map((line) => ({
        ...this.getRow(line as unknown as Record<string, string | number>),
        document: { schemaName: ModelNameEnum.FixedAsset, name: line.asset },
      }));
      if (lines.length) {
        this.reportData.push(this.getTotalRow(lines));
      }
    } finally {
      this.loading = false;
    }
  }
}
