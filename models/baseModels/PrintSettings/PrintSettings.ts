import { Attachment } from 'fyo/core/types';
import { Doc } from 'fyo/model/doc';
import { HiddenMap } from 'fyo/model/types';

export class PrintSettings extends Doc {
  logo?: Attachment;
  email?: string;
  phone?: string;
  address?: string;
  companyName?: string;
  color?: string;
  font?: string;
  displayLogo?: boolean;
  displayTime?: boolean;
  displayDescription?: boolean;
  displaytermsandconditions?: boolean;
  termsAndConditions?: string;
  posPrintWidth?: number;
  amountInWords?: boolean;
  printCopies?: string;
  headerStyle?: string;
  upiId?: string;
  override hidden: HiddenMap = {
    termsAndConditions: () => !this.displaytermsandconditions,
    copyLabels: () => !this.printCopies || this.printCopies === '1',
    letterheadImage: () => this.headerStyle !== 'Letterhead Image',
    letterheadSpace: () => this.headerStyle !== 'Pre-printed',
    showUpiQr: () => !this.upiId,
  };
}
