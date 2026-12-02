import { Doc } from 'fyo/model/doc';
import { FiltersMap } from 'fyo/model/types';
import { Money } from 'pesa';

export class BankStatementLine extends Doc {
  date?: Date;
  description?: string;
  reference?: string;
  amount?: Money;
  balance?: Money;
  matchedType?: 'Payment' | 'JournalEntry';
  matchedName?: string;

  static filters: FiltersMap = {
    matchedName: () => ({ submitted: true, cancelled: false }),
  };
}
