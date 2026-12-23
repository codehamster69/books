import { HiddenMap } from 'fyo/model/types';
import { Account as BaseAccount } from 'models/baseModels/Account/Account';

export class Account extends BaseAccount {
  isGroup?: boolean;
  scheduleLine?: string;

  /** Only for an account whose balance can be a long-term loan taken */
  get canBeLoan() {
    return (
      this.rootType === 'Liability' &&
      !this.isGroup &&
      !this.accountType &&
      ['', 'Automatic', 'longTermBorrowings'].includes(this.scheduleLine ?? '')
    );
  }

  hidden: HiddenMap = {
    loanDueOn: () => !this.canBeLoan,
    loanDueNext: () => !this.canBeLoan || !this.loanDueOn,
    loanDueBefore: () => !this.canBeLoan || !this.loanDueOn,
  };
}
