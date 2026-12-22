import { Fyo, t } from 'fyo';
import {
  Action,
  FormulaMap,
  ListViewSettings,
  ValidationMap,
} from 'fyo/model/types';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { ModelNameEnum } from 'models/types';
import {
  getAddedLPWithGrandTotal,
  getInvoiceActions,
  getReturnLoyaltyPoints,
  getTransactionStatusColumn,
} from '../../helpers';
import { Invoice } from '../Invoice/Invoice';
import { SalesInvoiceItem } from '../SalesInvoiceItem/SalesInvoiceItem';
import { LoyaltyProgram } from '../LoyaltyProgram/LoyaltyProgram';
import { DocValue } from 'fyo/core/types';
import { Party } from '../Party/Party';
import { ValidationError } from 'fyo/utils/errors';
import { Money } from 'pesa';
import { Doc } from 'fyo/model/doc';
import { getCreditLimitExcess } from 'utils/credit';

export class SalesInvoice extends Invoice {
  items?: SalesInvoiceItem[];

  async getPosting() {
    // A return posts on the opposite sides of the original bill. Returns made
    // from a bill carry negative quantities and totals, so their amounts are
    // negated to post positive reversals; a return keyed in with positive
    // amounts posts as is.
    const sign = this.isReturn && this.baseGrandTotal?.isNegative() ? -1 : 1;
    const exchangeRate = (this.exchangeRate ?? 1) * sign;
    const posting: LedgerPosting = new LedgerPosting(this, this.fyo);
    if (this.isReturn) {
      await posting.credit(this.account!, this.baseGrandTotal!.mul(sign));
    } else {
      await posting.debit(this.account!, this.baseGrandTotal!);
    }

    for (const item of this.items!) {
      if (this.isReturn) {
        await posting.debit(item.account!, item.amount!.mul(exchangeRate));
        continue;
      }
      await posting.credit(item.account!, item.amount!.mul(exchangeRate));
    }

    if (this.redeemLoyaltyPoints) {
      const loyaltyProgramDoc = (await this.fyo.doc.getDoc(
        ModelNameEnum.LoyaltyProgram,
        this.loyaltyProgram
      )) as LoyaltyProgram;

      if (this.isReturn && this.discountAfterTax) {
        await posting.credit(
          loyaltyProgramDoc.expenseAccount as string,
          this.fyo.pesa(this.loyaltyPoints ?? 0)
        );
      } else {
        const loyaltyAmount = this.isReturn
          ? this.fyo.pesa(await getReturnLoyaltyPoints(this))
          : await getAddedLPWithGrandTotal(
              this.fyo,
              this.loyaltyProgram as string,
              this.loyaltyPoints as number
            );
        await posting.debit(
          loyaltyProgramDoc.expenseAccount as string,
          loyaltyAmount
        );
      }
    }

    if (this.taxes) {
      for (const tax of this.taxes) {
        if (this.isReturn) {
          await posting.debit(tax.account!, tax.amount!.mul(exchangeRate));
          continue;
        }
        await posting.credit(tax.account!, tax.amount!.mul(exchangeRate));
      }
    }

    const discountAmount = this.getTotalDiscount();
    const discountAccount = this.fyo.singles.AccountingSettings
      ?.discountAccount as string | undefined;
    if (discountAccount && discountAmount.mul(sign).isPositive()) {
      if (this.isReturn) {
        await posting.credit(discountAccount, discountAmount.mul(exchangeRate));
      } else {
        await posting.debit(discountAccount, discountAmount.mul(exchangeRate));
      }
    }

    await this.postOtherCharges(posting);
    await posting.makeRoundOffEntry();
    return posting;
  }

  formulas: FormulaMap = {
    ...this.formulas,
    // The party's salesman, unless one was picked (or cleared) by hand. A
    // return takes it from its invoice, so the right person is charged.
    salesPerson: {
      formula: async (fieldname) => {
        const keep =
          fieldname !== 'party' &&
          (!this.notInserted || typeof this.salesPerson === 'string');
        if (keep || !this.party) {
          return this.salesPerson ?? undefined;
        }

        const [schemaName, name] = this.returnAgainst
          ? [this.schemaName, this.returnAgainst]
          : [ModelNameEnum.Party, this.party];
        return (
          ((await this.fyo.getValue(schemaName, name, 'salesPerson')) as
            | string
            | undefined) ?? ''
        );
      },
      dependsOn: ['party', 'salesPerson'],
    },
  };

  async beforeSubmit() {
    await validateCreditLimit(this);
    await super.beforeSubmit();
  }

  validations: ValidationMap = {
    loyaltyPoints: async (value: DocValue) => {
      if (!this.redeemLoyaltyPoints || this.isSubmitted || this.isReturn) {
        return;
      }

      const partyDoc = (await this.fyo.doc.getDoc(
        ModelNameEnum.Party,
        this.party
      )) as Party;

      if ((value as number) <= 0) {
        throw new ValidationError(t`Points must be greather than 0`);
      }

      if ((value as number) > (partyDoc?.loyaltyPoints || 0)) {
        throw new ValidationError(
          t`${this.party as string} only has ${
            partyDoc.loyaltyPoints as number
          } points`
        );
      }

      const loyaltyProgramDoc = (await this.fyo.doc.getDoc(
        ModelNameEnum.LoyaltyProgram,
        this.loyaltyProgram
      )) as LoyaltyProgram;
      const toDate = loyaltyProgramDoc?.toDate as Date;
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      if (toDate && new Date(toDate).getTime() < today.getTime()) {
        return;
      }

      if (!this?.grandTotal) {
        return;
      }

      const loyaltyPoint =
        ((value as number) || 0) *
        ((loyaltyProgramDoc?.conversionFactor as number) || 0);

      if (!this.isReturn) {
        const totalDiscount = this.getTotalDiscount();
        let baseGrandTotal;

        if (!this.taxes!.length) {
          baseGrandTotal = (this.netTotal as Money).sub(totalDiscount);
        } else {
          baseGrandTotal = ((this.taxes ?? []) as Doc[])
            .map((doc) => doc.amount as Money)
            .reduce((a, b) => {
              if (this.isReturn) {
                return a.abs().add(b.abs()).neg();
              }
              return a.add(b.abs());
            }, (this.netTotal as Money).abs())
            .sub(totalDiscount);
        }

        if (baseGrandTotal?.lt(loyaltyPoint)) {
          throw new ValidationError(
            t`no need ${value as number} points to purchase this item`
          );
        }
      }
    },
  };

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        getTransactionStatusColumn(),
        'party',
        'date',
        'baseGrandTotal',
        'outstandingAmount',
      ],
    };
  }

  static getActions(fyo: Fyo): Action[] {
    return getInvoiceActions(fyo, ModelNameEnum.SalesInvoice);
  }
}

/**
 * Blocks a sale that would take the customer's total outstanding above
 * their credit limit. Returns and cash sales (auto payment) are not checked.
 */
async function validateCreditLimit(doc: SalesInvoice) {
  if (doc.isReturn || doc.makeAutoPayment || !doc.party) {
    return;
  }

  const creditLimit = (await doc.fyo.getValue(
    ModelNameEnum.Party,
    doc.party,
    'creditLimit'
  )) as Money | undefined;
  if (!creditLimit || !creditLimit.isPositive()) {
    return;
  }

  const [totals] = await doc.fyo.db.getOutstanding({
    invoiceType: ModelNameEnum.SalesInvoice,
    asOfDate: '9999-12-31',
    party: doc.party,
  });
  const outstanding = Number(totals?.total ?? 0);
  const bill = (doc.baseGrandTotal ?? doc.fyo.pesa(0)).float;
  const excess = getCreditLimitExcess(creditLimit.float, outstanding, bill);
  if (!excess) {
    return;
  }

  const format = (value: number) =>
    doc.fyo.format(doc.fyo.pesa(value), 'Currency');
  throw new ValidationError(
    t`This bill takes ${doc.party} over their credit limit of ${format(
      creditLimit.float
    )}. Outstanding is ${format(outstanding)}, this bill is ${format(
      bill
    )}, so the limit is exceeded by ${format(
      excess
    )}. Collect a payment first or raise the limit on the party.`
  );
}
