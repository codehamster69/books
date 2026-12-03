import { SchemaStub } from '../../types';
import AccountingSettings from './AccountingSettings.json';
import Address from './Address.json';
import EInvoiceRecord from './EInvoiceRecord.json';
import Item from './Item.json';
import Party from './Party.json';
import PurchaseInvoice from './PurchaseInvoice.json';
import SalesInvoice from './SalesInvoice.json';
import TdsChallan from './TdsChallan.json';
import TdsChallanItem from './TdsChallanItem.json';

export default [
  AccountingSettings,
  Address,
  EInvoiceRecord,
  Item,
  Party,
  PurchaseInvoice,
  SalesInvoice,
  TdsChallan,
  TdsChallanItem,
] as SchemaStub[];
