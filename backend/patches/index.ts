import { Patch } from '../database/types';
import addUOMs from './addUOMs';
import createInventoryNumberSeries from './createInventoryNumberSeries';
import fixRoundOffAccount from './fixRoundOffAccount';
import testPatch from './testPatch';
import updateSchemas from './updateSchemas';
import setPaymentReferenceType from './setPaymentReferenceType';
import fixLedgerDateTime from './v0_21_0/fixLedgerDateTime';
import fixItemHSNField from './fixItemHSNField';
import createPaymentMethods from './createPaymentMethods';
import removeERPNextIntegration from './removeERPNextIntegration';
import addRaiseArrears from './addRaiseArrears';
import countSpecialAllowance from './countSpecialAllowance';
import createSalaryComponents from './createSalaryComponents';
import showExistingRetailFeatures from './showExistingRetailFeatures';

export default [
  { name: 'testPatch', version: '0.5.0-beta.0', patch: testPatch },
  {
    name: 'updateSchemas',
    version: '0.5.0-beta.0',
    patch: updateSchemas,
    priority: 100,
    beforeAuditOnly: true,
  },
  {
    name: 'addUOMs',
    version: '0.6.0-beta.0',
    patch: addUOMs,
  },
  {
    name: 'fixRoundOffAccount',
    version: '0.6.3-beta.0',
    patch: fixRoundOffAccount,
  },
  {
    name: 'createInventoryNumberSeries',
    version: '0.6.6-beta.0',
    patch: createInventoryNumberSeries,
  },
  {
    name: 'setPaymentReferenceType',
    version: '0.20.1',
    patch: setPaymentReferenceType,
    beforeAuditOnly: true,
  },
  {
    name: 'fixLedgerDateTime',
    version: '0.21.2',
    patch: fixLedgerDateTime,
    beforeAuditOnly: true,
  },
  { name: 'fixItemHSNField', version: '0.24.0', patch: fixItemHSNField },
  {
    name: 'createPaymentMethods',
    version: '0.25.1',
    patch: createPaymentMethods,
  },
  {
    name: 'removeERPNextIntegration',
    version: '0.37.0',
    patch: removeERPNextIntegration,
  },
  {
    name: 'showExistingRetailFeatures',
    version: '0.37.0',
    patch: showExistingRetailFeatures,
  },
  {
    name: 'createSalaryComponents',
    version: '0.41.0',
    patch: createSalaryComponents,
  },
  {
    name: 'countSpecialAllowance',
    version: '0.41.2',
    patch: countSpecialAllowance,
  },
  {
    name: 'addRaiseArrears',
    version: '0.41.3',
    patch: addRaiseArrears,
  },
] as Patch[];
