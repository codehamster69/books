import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { FiltersMap } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { matchStatement } from '../../../importers/bank/matchStatement';
import type { StatementLine } from 'importers/bank/parseStatement';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { DEFAULT_MONEY_SCALE, unitsFromDecimal } from 'utils/exactMoney';
import { BankStatementLine } from './BankStatementLine';

/**
 * An imported bank statement. Matching a line to a voucher marks that
 * voucher as cleared on the line's date; the voucher itself is never edited,
 * so posted entries stay untouched.
 */
export class BankStatement extends Doc {
  account?: string;
  fromDate?: Date;
  toDate?: Date;
  openingBalance?: Money;
  closingBalance?: Money;
  lines?: BankStatementLine[];

  static filters: FiltersMap = {
    account: () => ({ accountType: 'Bank', isGroup: false }),
  };

  async validate() {
    await super.validate();
    await this.validateAccount();
    this.validateLines();
    await this.validateMatches();
  }

  async validateAccount() {
    const accountType = await this.fyo.getValue(
      ModelNameEnum.Account,
      this.account!,
      'accountType'
    );
    if (accountType !== 'Bank') {
      throw new ValidationError(
        t`${this.account!} is not a bank account. Set its Account Type to Bank.`
      );
    }
  }

  validateLines() {
    for (const line of this.lines ?? []) {
      if (!line.amount || line.amount.isZero()) {
        throw new ValidationError(
          t`Row ${line.idx! + 1}: a bank transaction needs a non-zero amount`
        );
      }
    }
  }

  /**
   * Each match must be a live voucher that moved exactly this amount through
   * this bank account, and no voucher may be matched twice.
   */
  async validateMatches() {
    const matched = (this.lines ?? []).filter((line) => line.matchedName);
    if (!matched.length) {
      return;
    }

    const entries = await this.fyo.db.getBankBookEntries({
      account: this.account!,
      toDate: '9999-12-31',
    });
    const byVoucher = new Map(
      entries.map((entry) => [
        `${entry.referenceType}\u0000${entry.referenceName}`,
        entry,
      ])
    );

    const seen = new Set<string>();
    for (const line of matched) {
      const key = `${line.matchedType!}\u0000${line.matchedName!}`;
      const row = line.idx! + 1;
      if (seen.has(key)) {
        throw new ValidationError(
          t`Row ${row}: ${line.matchedName!} is matched to more than one transaction`
        );
      }
      seen.add(key);

      const entry = byVoucher.get(key);
      if (!entry) {
        throw new ValidationError(
          t`Row ${row}: ${line.matchedName!} is not a posted entry in ${this
            .account!}`
        );
      }

      if (
        unitsFromDecimal(entry.amount, DEFAULT_MONEY_SCALE) !==
        unitsFromDecimal(line.amount!.store, DEFAULT_MONEY_SCALE)
      ) {
        throw new ValidationError(
          t`Row ${row}: the amount differs from ${line.matchedName!}`
        );
      }

      const elsewhere = await this.fyo.db.getAllRaw(
        ModelNameEnum.BankStatementLine,
        {
          fields: ['parent'],
          filters: {
            matchedType: line.matchedType!,
            matchedName: line.matchedName!,
            ...(this.name ? { parent: ['!=', this.name] } : {}),
          },
          limit: 1,
        }
      );
      if (elsewhere.length) {
        throw new ValidationError(
          t`Row ${row}: ${line.matchedName!} is already matched in bank statement ${String(
            elsewhere[0].parent
          )}`
        );
      }
    }
  }

  /**
   * Fills in suggested matches for unmatched lines. Vouchers already matched
   * here or in another statement are not offered again. Returns the number
   * of lines matched.
   */
  async suggestMatches(): Promise<number> {
    if (!this.account) {
      return 0;
    }

    const lines = this.lines ?? [];
    const toDate = lines.reduce(
      (max, line) => (toISODate(line.date) > max ? toISODate(line.date) : max),
      ''
    );
    if (!toDate) {
      return 0;
    }

    const taken = new Set(
      lines
        .filter((line) => line.matchedName)
        .map((line) => `${line.matchedType!}\u0000${line.matchedName!}`)
    );
    const entries = (
      await this.fyo.db.getBankBookEntries({
        account: this.account,
        toDate: addDays(toDate, 3),
      })
    ).filter(
      (entry) =>
        !entry.clearedOn &&
        !taken.has(`${entry.referenceType}\u0000${entry.referenceName}`)
    );

    const open = lines.filter((line) => !line.matchedName);
    const statementLines: StatementLine[] = open.map((line, index) => ({
      row: index,
      date: toISODate(line.date),
      description: line.description ?? '',
      reference: line.reference ?? '',
      amount: line.amount!.store,
    }));

    const matches = matchStatement(statementLines, entries);
    for (const match of matches) {
      await open[match.line].set({
        matchedType: match.referenceType,
        matchedName: match.referenceName,
      });
    }
    return matches.length;
  }
}

function toISODate(date: Date | string | undefined) {
  if (!date) {
    return '';
  }
  if (typeof date === 'string') {
    return date.slice(0, 10);
  }
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
