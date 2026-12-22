import { Doc } from 'fyo/model/doc';
import { FormulaMap } from 'fyo/model/types';
import { Money } from 'pesa';

/** Social welfare surcharge as a share of basic duty (Finance Act 2018, s.110) */
const surchargePercent = 10;

/**
 * One line of a bill of entry. The amounts are worked out from the rates but
 * can be typed over, since customs rounds them and some goods are exempt from
 * the surcharge. IGST is charged on the assessable value plus every customs
 * duty (Customs Tariff Act, s.3(8)).
 */
export class BillOfEntryItem extends Doc {
  description?: string;
  assessableValue?: Money;
  dutyRate?: number;
  basicDuty?: Money;
  surcharge?: Money;
  otherDuty?: Money;
  igstRate?: number;
  igst?: Money;
  capitalGoods?: boolean;
  blockedCredit?: boolean;

  /** Duty that is always a cost, never a credit */
  getDuty(): Money {
    return [this.basicDuty, this.surcharge, this.otherDuty].reduce(
      (sum: Money, value) => sum.add(value ?? 0),
      this.fyo.pesa(0)
    );
  }

  getTaxableValue(): Money {
    return this.getDuty().add(this.assessableValue ?? 0);
  }

  formulas: FormulaMap = {
    basicDuty: {
      formula: () =>
        (this.assessableValue ?? this.fyo.pesa(0)).percent(this.dutyRate ?? 0),
      dependsOn: ['assessableValue', 'dutyRate'],
    },
    surcharge: {
      // Not while saving, which would undo a zero typed for exempt goods.
      formula: () =>
        this.isSyncing
          ? undefined
          : (this.basicDuty ?? this.fyo.pesa(0)).percent(surchargePercent),
      dependsOn: ['assessableValue', 'dutyRate', 'basicDuty'],
    },
    igst: {
      formula: () => this.getTaxableValue().percent(this.igstRate ?? 0),
      dependsOn: [
        'assessableValue',
        'dutyRate',
        'basicDuty',
        'surcharge',
        'otherDuty',
        'igstRate',
      ],
    },
  };
}
