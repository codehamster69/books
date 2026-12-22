import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import {
  Action,
  DefaultMap,
  FormulaMap,
  HiddenMap,
  ListsMap,
  ListViewSettings,
  RequiredMap,
  ValidationMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import {
  validateEmail,
  validatePhoneNumber,
} from 'fyo/model/validationFunction';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { isValidPan } from 'regional/in/tds-rules';
import { toDay } from './data';
import { getStateOptions } from './states';

const pattern = (regex: RegExp, message: () => string) => (value: unknown) => {
  if (value && !regex.test(String(value))) {
    throw new ValidationError(message());
  }
};

export class Employee extends Doc {
  employeeCode?: string;
  officialName?: string;
  dateOfJoining?: Date | string;
  dateOfLeaving?: Date | string | null;
  leavingReason?: string;
  dateOfBirth?: Date | string | null;
  email?: string;
  phone?: string;
  salaryType?: 'Monthly' | 'Daily';
  salary?: Doc[];
  totalSalary?: Money;

  async validate() {
    await super.validate();
    const joined = toDay(this.dateOfJoining);
    const left = toDay(this.dateOfLeaving);
    if (left && left < joined) {
      throw new ValidationError(t`Leaving date is before the joining date.`);
    }
    const born = toDay(this.dateOfBirth);
    if (born && born >= joined) {
      throw new ValidationError(t`Check the date of birth.`);
    }
    const components = (this.salary ?? []).map((row) => String(row.component));
    const repeated = components.find((c, i) => components.indexOf(c) !== i);
    if (repeated) {
      throw new ValidationError(t`${repeated} is in the salary twice.`);
    }
    if ((this.salary ?? []).some((row) => (row.amount as Money).isNegative())) {
      throw new ValidationError(t`Salary amounts cannot be negative.`);
    }
  }

  formulas: FormulaMap = {
    totalSalary: {
      formula: async () => {
        let total = this.fyo.pesa(0);
        for (const row of this.salary ?? []) {
          const type = row.component
            ? await this.fyo.getValue(
                ModelNameEnum.SalaryComponent,
                String(row.component),
                'type'
              )
            : 'Earning';
          if (type !== 'Deduction') {
            total = total.add((row.amount as Money | undefined) ?? 0);
          }
        }
        return total;
      },
      dependsOn: ['salary'],
    },
  };

  required: RequiredMap = { leavingReason: () => !!this.dateOfLeaving };

  hidden: HiddenMap = {
    leavingReason: () => !this.dateOfLeaving,
    costCenter: () => !this.fyo.singles.AccountingSettings?.enableCostCenters,
  };

  validations: ValidationMap = {
    email: validateEmail,
    phone: validatePhoneNumber,
    pan: (value) => {
      if (value && !isValidPan(String(value))) {
        throw new ValidationError(t`PAN looks like ABCPK1234F.`);
      }
    },
    uan: pattern(/^\d{12}$/, () => t`UAN has 12 digits.`),
    esiNumber: pattern(/^\d{10}$/, () => t`ESI number has 10 digits.`),
    ifsc: pattern(
      /^[A-Z]{4}0[A-Z0-9]{6}$/,
      () => t`IFSC looks like SBIN0001234.`
    ),
    bankAccountNumber: pattern(
      /^[A-Za-z0-9]{5,20}$/,
      () => t`Check the bank account number.`
    ),
  };

  static defaults: DefaultMap = { leavePerYear: () => 0 };

  static lists: ListsMap = { workState: () => getStateOptions() };

  static getActions(): Action[] {
    return [
      {
        label: t`Tax details`,
        group: t`Create`,
        condition: (doc) => !doc.notInserted,
        action: async (doc, router) => {
          const declaration = doc.fyo.doc.getNewDoc(
            ModelNameEnum.TaxDeclaration,
            { employee: doc.name! }
          );
          await router.push(
            `/edit/${declaration.schemaName}/${declaration.name!}`
          );
        },
      },
      {
        label: t`Advance`,
        group: t`Create`,
        condition: (doc) => !doc.notInserted,
        action: async (doc, router) => {
          const advance = doc.fyo.doc.getNewDoc(ModelNameEnum.EmployeeAdvance, {
            employee: doc.name!,
          });
          await router.push(`/edit/${advance.schemaName}/${advance.name!}`);
        },
      },
    ];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        'designation',
        'dateOfJoining',
        'dateOfLeaving',
        'totalSalary',
      ],
    };
  }
}
