import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { toDepreciableAsset, toPaise } from 'models/baseModels/FixedAsset/data';
import { ModelNameEnum } from 'models/types';
import {
  BlockYear,
  getBlockYear,
  getTaxBlockOptions,
  TaxAsset,
} from 'regional/in/depreciation-rules';
import getCommonExportActions from 'reports/commonExporter';
import { YearColumn, YearReport } from './YearReport';

export type BlockLine = BlockYear & { block: string; label: string };

export async function getIncomeTaxDepreciation(
  fyo: Fyo,
  year: number
): Promise<BlockLine[]> {
  // The tax block fields exist only for Indian companies.
  if (!fyo.schemaMap.TaxBlockOpening) {
    return [];
  }
  const assets = await fyo.db.getAllRaw(ModelNameEnum.FixedAsset, {
    fields: [
      'taxBlock',
      'cost',
      'purchaseDate',
      'putToUseDate',
      'saleDate',
      'saleAmount',
    ],
  });
  const openings = await fyo.db.getAllRaw(ModelNameEnum.TaxBlockOpening, {
    fields: ['taxBlock', 'startYear', 'openingWdv'],
  });

  const lines: BlockLine[] = [];
  for (const { value, label } of getTaxBlockOptions()) {
    const inBlock: TaxAsset[] = assets
      .filter((row) => row.taxBlock === value)
      .map((row) => ({
        ...toDepreciableAsset(row),
        saleAmount: toPaise(row.saleAmount),
      }));
    const opening = openings.find((row) => row.taxBlock === value);
    const line = getBlockYear(
      value,
      inBlock,
      year,
      opening && {
        year: Number(opening.startYear),
        wdv: toPaise(opening.openingWdv),
      }
    );
    if (
      line &&
      (line.openingWdv ||
        line.additionsFull ||
        line.additionsHalf ||
        line.saleProceeds)
    ) {
      lines.push({ ...line, block: value, label });
    }
  }
  return lines;
}

/** Depreciation under the Income-tax Act, by block of assets. */
export class IncomeTaxDepreciation extends YearReport {
  static get title(): string {
    return t`Depreciation (Income Tax)`;
  }

  static reportName = 'income-tax-depreciation';

  columnList: YearColumn[] = [
    ['label', t`Block`, 'Data', 2],
    ['openingWdv', t`Opening WDV`, 'Currency', 1.1],
    ['additionsFull', t`Added, 180 Days or More`, 'Currency', 1.1],
    ['additionsHalf', t`Added, Under 180 Days`, 'Currency', 1.1],
    ['saleProceeds', t`Sale Proceeds`, 'Currency', 1.1],
    ['depreciation', t`Depreciation`, 'Currency', 1.1],
    ['closingWdv', t`Closing WDV`, 'Currency', 1.1],
    ['shortTermGain', t`Short-term Gain`, 'Currency', 1.1],
  ];

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const lines = await getIncomeTaxDepreciation(
        this.fyo,
        Number(this.financialYear)
      );
      this.reportData = lines.map((line) =>
        this.getRow(line as unknown as Record<string, string | number>)
      );
      if (lines.length) {
        this.reportData.push(this.getTotalRow(lines));
      }
    } finally {
      this.loading = false;
    }
  }
}
