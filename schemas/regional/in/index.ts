import { SchemaStub } from '../../types';
import Account from './Account.json';
import AccountingSettings from './AccountingSettings.json';
import Address from './Address.json';
import BillOfEntry from './BillOfEntry.json';
import BillOfEntryItem from './BillOfEntryItem.json';
import EInvoiceRecord from './EInvoiceRecord.json';
import FixedAsset from './FixedAsset.json';
import Gstr9cStatement from './Gstr9cStatement.json';
import Employee from './payroll/Employee.json';
import EmployeeAdvance from './payroll/EmployeeAdvance.json';
import EmployeeSalaryItem from './payroll/EmployeeSalaryItem.json';
import Item from './Item.json';
import ItcReversal from './ItcReversal.json';
import LandedCostCharge from './LandedCostCharge.json';
import Party from './Party.json';
import PayRun from './payroll/PayRun.json';
import PayRunAdjustment from './payroll/PayRunAdjustment.json';
import PayRunEmployee from './payroll/PayRunEmployee.json';
import PayRunLine from './payroll/PayRunLine.json';
import PayrollDues from './payroll/PayrollDues.json';
import PayrollSettings from './payroll/PayrollSettings.json';
import PurchaseInvoice from './PurchaseInvoice.json';
import PurchaseInvoiceItem from './PurchaseInvoiceItem.json';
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
  Account,
  AccountingSettings,
  Address,
  BillOfEntry,
  BillOfEntryItem,
  EInvoiceRecord,
  Employee,
  EmployeeAdvance,
  EmployeeSalaryItem,
  FixedAsset,
  Gstr9cStatement,
  Item,
  ItcReversal,
  LandedCostCharge,
  Party,
  PayRun,
  PayRunAdjustment,
  PayRunEmployee,
  PayRunLine,
  PayrollDues,
  PayrollSettings,
  PurchaseInvoice,
  PurchaseInvoiceItem,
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
