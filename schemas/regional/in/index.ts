import { SchemaStub } from '../../types';
import AccountingSettings from './AccountingSettings.json';
import Address from './Address.json';
import EInvoiceRecord from './EInvoiceRecord.json';
import FixedAsset from './FixedAsset.json';
import Gstr9cStatement from './Gstr9cStatement.json';
import Item from './Item.json';
import Party from './Party.json';
import PurchaseInvoice from './PurchaseInvoice.json';
import SalesInvoice from './SalesInvoice.json';
import SelfInvoiceRecord from './SelfInvoiceRecord.json';
import TaxBlockOpening from './TaxBlockOpening.json';
import TcsChallan from './TcsChallan.json';
import TcsChallanItem from './TcsChallanItem.json';
import TdsChallan from './TdsChallan.json';
import TdsChallanItem from './TdsChallanItem.json';

export default [
  AccountingSettings,
  Address,
  EInvoiceRecord,
  FixedAsset,
  Gstr9cStatement,
  Item,
  Party,
  PurchaseInvoice,
  SalesInvoice,
  SelfInvoiceRecord,
  TaxBlockOpening,
  TcsChallan,
  TcsChallanItem,
  TdsChallan,
  TdsChallanItem,
] as SchemaStub[];
