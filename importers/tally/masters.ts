import { DateTime } from 'luxon';
import type { XmlNode } from './xml';

export interface TallyGroup {
  name: string;
  parent: string;
}

export interface TallyLedger extends TallyGroup {
  openingBalance: string;
  closingBalance?: string;
  gstin: string;
  state: string;
  address: string[];
  pincode: string;
  email: string;
  phone: string;
  incomeTaxNumber: string;
}

export interface TallyUnit {
  name: string;
  decimalPlaces: number;
}

export interface TallyStockItem extends TallyGroup {
  unit: string;
  openingQuantity: string;
  openingValue: string;
  hsnCode: string;
}

export interface TallyMasters {
  groups: TallyGroup[];
  ledgers: TallyLedger[];
  units: TallyUnit[];
  stockGroups: TallyGroup[];
  stockItems: TallyStockItem[];
  companyName?: string;
  booksFrom?: string;
  voucherTypes?: TallyGroup[];
  warnings?: string[];
  /** Product the masters came from, used to label renamed accounts. */
  source?: string;
}

const fieldsByMaster: Record<string, string[]> = {
  GROUP: ['PARENT'],
  VOUCHERTYPE: ['PARENT'],
  LEDGER: [
    'PARENT',
    'OPENINGBALANCE',
    'CLOSINGBALANCE',
    'PARTYGSTIN',
    'GSTIN',
    'LEDGSTREGDETAILS.LIST',
    'LEDMAILINGDETAILS.LIST',
    'GSTREGISTRATIONTYPE',
    'ISBILLWISEON',
    'TAXTYPE',
    'GSTDUTYHEAD',
    'BILLALLOCATIONS.LIST',
    'LEDSTATENAME',
    'STATENAME',
    'ADDRESS.LIST',
    'PINCODE',
    'EMAIL',
    'LEDGERPHONE',
    'LEDGERMOBILE',
    'INCOMETAXNUMBER',
  ],
  UNIT: ['DECIMALPLACES'],
  STOCKGROUP: ['PARENT'],
  STOCKITEM: [
    'PARENT',
    'BASEUNITS',
    'OPENINGBALANCE',
    'OPENINGVALUE',
    'GSTDETAILS.LIST',
    'HSNDETAILS.LIST',
  ],
};

const listFields = new Map([
  ['NAME.LIST', ['NAME']],
  ['ADDRESS.LIST', ['ADDRESS']],
  // TallyPrime 3.0+: dated GST registration and mailing address.
  [
    'LEDGSTREGDETAILS.LIST',
    [
      'GSTIN',
      'APPLICABLEFROM',
      'GSTREGISTRATIONTYPE',
      'STATE',
      'PLACEOFSUPPLY',
      'ISOTHTERRITORYASSESSEE',
      'CONSIDERPURCHASEFOREXPORT',
      'ISTRANSPORTER',
      'ISCOMMONPARTY',
    ],
  ],
  [
    'LEDMAILINGDETAILS.LIST',
    [
      'ADDRESS.LIST',
      'APPLICABLEFROM',
      'MAILINGNAME',
      'STATE',
      'COUNTRY',
      'PINCODE',
    ],
  ],
  // Bill-wise opening balances; the ledger's OPENINGBALANCE is their total.
  [
    'BILLALLOCATIONS.LIST',
    ['NAME', 'BILLDATE', 'ISADVANCE', 'OPENINGBALANCE', 'BILLCREDITPERIOD'],
  ],
  ['GSTDETAILS.LIST', ['HSNCODE']],
  ['HSNDETAILS.LIST', ['HSNCODE']],
]);

function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((entry) => entry.name === name);
}

export function value(node: XmlNode, name: string): string {
  return child(node, name)?.text.trim() ?? '';
}

function nestedValue(node: XmlNode, list: string, name: string): string {
  for (const entry of node.children) {
    if (entry.name === list) {
      const found = value(entry, name);
      if (found) {
        return found;
      }
    }
  }
  return '';
}

/** Address lines; TallyPrime 3.0+ keeps them in the latest mailing details. */
function readAddress(node: XmlNode): string[] {
  const lines = (list?: XmlNode) =>
    (list?.children ?? [])
      .filter((entry) => entry.name === 'ADDRESS')
      .map((entry) => entry.text.trim())
      .filter(Boolean);
  const direct = lines(child(node, 'ADDRESS.LIST'));
  if (direct.length) {
    return direct;
  }
  const mailing = node.children
    .filter((entry) => entry.name === 'LEDMAILINGDETAILS.LIST')
    .sort((a, b) =>
      value(a, 'APPLICABLEFROM').localeCompare(value(b, 'APPLICABLEFROM'))
    );
  return lines(child(mailing.at(-1) ?? node, 'ADDRESS.LIST'));
}

function readMaster(
  node: XmlNode,
  masters: TallyMasters,
  warnings: Set<string>
) {
  const supported = Object.hasOwn(fieldsByMaster, node.name)
    ? fieldsByMaster[node.name]
    : undefined;
  if (!supported) {
    warnings.add(`Unsupported Tally master ${node.name}`);
    return;
  }

  const name =
    node.attrs.NAME?.trim() ?? nestedValue(node, 'NAME.LIST', 'NAME');
  if (!name) {
    throw new Error(`Tally ${node.name} has no name`);
  }

  for (const field of node.children) {
    if (
      field.name !== 'NAME.LIST' &&
      !supported.includes(field.name) &&
      (field.text.trim() || field.children.length)
    ) {
      warnings.add(`Unsupported Tally ${node.name} field ${field.name}`);
    }

    const listField = listFields.get(field.name);
    if (listField) {
      for (const entry of field.children) {
        if (
          !listField.includes(entry.name) &&
          (entry.text.trim() || entry.children.length)
        ) {
          warnings.add(
            `Unsupported Tally ${node.name} field ${field.name}/${entry.name}`
          );
        }
      }
    }
  }

  const parentText = value(node, 'PARENT');
  const parent = /^primary$/i.test(parentText) ? '' : parentText;
  const group = { name, parent };

  switch (node.name) {
    case 'VOUCHERTYPE':
      (masters.voucherTypes ??= []).push(group);
      break;
    case 'GROUP':
      masters.groups.push(group);
      break;
    case 'LEDGER':
      masters.ledgers.push({
        ...group,
        openingBalance: value(node, 'OPENINGBALANCE') || '0',
        closingBalance: value(node, 'CLOSINGBALANCE') || undefined,
        gstin:
          value(node, 'PARTYGSTIN') ||
          value(node, 'GSTIN') ||
          nestedValue(node, 'LEDGSTREGDETAILS.LIST', 'GSTIN'),
        state:
          value(node, 'LEDSTATENAME') ||
          value(node, 'STATENAME') ||
          nestedValue(node, 'LEDMAILINGDETAILS.LIST', 'STATE') ||
          nestedValue(node, 'LEDGSTREGDETAILS.LIST', 'STATE'),
        address: readAddress(node),
        pincode:
          value(node, 'PINCODE') ||
          nestedValue(node, 'LEDMAILINGDETAILS.LIST', 'PINCODE'),
        email: value(node, 'EMAIL'),
        phone: value(node, 'LEDGERPHONE') || value(node, 'LEDGERMOBILE'),
        incomeTaxNumber: value(node, 'INCOMETAXNUMBER'),
      });
      break;
    case 'UNIT':
      masters.units.push({
        name,
        decimalPlaces: Number(value(node, 'DECIMALPLACES')),
      });
      break;
    case 'STOCKGROUP':
      masters.stockGroups.push(group);
      break;
    case 'STOCKITEM':
      masters.stockItems.push({
        ...group,
        unit: value(node, 'BASEUNITS'),
        openingQuantity: value(node, 'OPENINGBALANCE'),
        openingValue: value(node, 'OPENINGVALUE'),
        hsnCode:
          nestedValue(node, 'GSTDETAILS.LIST', 'HSNCODE') ||
          nestedValue(node, 'HSNDETAILS.LIST', 'HSNCODE'),
      });
      break;
  }
}

export function parseTallyMasters(root: XmlNode): TallyMasters {
  const masters: TallyMasters = {
    groups: [],
    ledgers: [],
    units: [],
    stockGroups: [],
    stockItems: [],
  };
  const warnings = new Set<string>();
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.name === 'TALLYMESSAGE') {
      for (const master of node.children) {
        if (master.name === 'COMPANY') {
          pending.push(master);
        } else if (master.name !== 'VOUCHER') {
          readMaster(master, masters, warnings);
        }
      }
      continue;
    }

    const text = node.text.trim();
    if (node.name === 'COMPANY') {
      const name = node.attrs.NAME ?? value(node, 'NAME');
      if (name.trim()) {
        masters.companyName ??= name.trim();
      }
    } else if (
      text &&
      ['SVCURRENTCOMPANY', 'COMPANYNAME'].includes(node.name)
    ) {
      masters.companyName ??= text;
    } else if (text && ['BOOKSFROM', 'BOOKSFROMDATE'].includes(node.name)) {
      const date = /^\d{8}$/.test(text)
        ? DateTime.fromFormat(text, 'yyyyMMdd')
        : DateTime.fromISO(text);
      if (date.isValid) {
        masters.booksFrom ??= date.toISODate();
      } else {
        warnings.add(`Invalid Tally books-from date ${text}`);
      }
    }

    for (let index = node.children.length - 1; index >= 0; index--) {
      pending.push(node.children[index]);
    }
  }

  masters.warnings = [...warnings];
  return masters;
}
