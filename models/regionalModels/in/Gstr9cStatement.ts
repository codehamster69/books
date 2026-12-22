import { Doc } from 'fyo/model/doc';

/**
 * What the user typed for one year's GSTR-9C, named by the year in which the
 * financial year starts. The figures from the books are not stored.
 */
export class Gstr9cStatement extends Doc {
  actName?: string;
  accountsLeftOut?: string;
  expenseHeads?: string;
  amounts?: string;
  reasons6?: string;
  reasons8?: string;
  reasons10?: string;
  reasons13?: string;
  reasons15?: string;
}
