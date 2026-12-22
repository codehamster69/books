import { SchemaStub } from '../../types';
import AccountingSettings from './AccountingSettings.json';
import Address from './Address.json';
import EInvoiceRecord from './EInvoiceRecord.json';
import FixedAsset from './FixedAsset.json';
import Employee from './payroll/Employee.json';
import EmployeeAdvance from './payroll/EmployeeAdvance.json';
import EmployeeSalaryItem from './payroll/EmployeeSalaryItem.json';
import Item from './Item.json';
import Party from './Party.json';
import PayRun from './payroll/PayRun.json';
import PayRunAdjustment from './payroll/PayRunAdjustment.json';
import PayRunEmployee from './payroll/PayRunEmployee.json';
import PayRunLine from './payroll/PayRunLine.json';
import PayrollDues from './payroll/PayrollDues.json';
import PayrollSettings from './payroll/PayrollSettings.json';
import PurchaseInvoice from './PurchaseInvoice.json';
import SalaryComponent from './payroll/SalaryComponent.json';
import SalaryPayment from './payroll/SalaryPayment.json';
import SalaryPaymentItem from './payroll/SalaryPaymentItem.json';
import SalesInvoice from './SalesInvoice.json';
import SelfInvoiceRecord from './SelfInvoiceRecord.json';
import TaxBlockOpening from './TaxBlockOpening.json';
import TaxDeclaration from './payroll/TaxDeclaration.json';
import TcsChallan from './TcsChallan.json';
import TcsChallanItem from './TcsChallanItem.json';
import TdsChallan from './TdsChallan.json';
import TdsChallanItem from './TdsChallanItem.json';

export default [
  AccountingSettings,
  Address,
  EInvoiceRecord,
  Employee,
  EmployeeAdvance,
  EmployeeSalaryItem,
  FixedAsset,
  Item,
  Party,
  PayRun,
  PayRunAdjustment,
  PayRunEmployee,
  PayRunLine,
  PayrollDues,
  PayrollSettings,
  PurchaseInvoice,
  SalaryComponent,
  SalaryPayment,
  SalaryPaymentItem,
  SalesInvoice,
  SelfInvoiceRecord,
  TaxBlockOpening,
  TaxDeclaration,
  TcsChallan,
  TcsChallanItem,
  TdsChallan,
  TdsChallanItem,
] as SchemaStub[];
