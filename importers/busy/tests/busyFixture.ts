import type { BusyRow, BusyYear } from '../convert';

/**
 * A made-up Busy company ("Demo Hardware", two financial years) shaped like
 * the tables in Busy's db1YYYY.bds files. Shared by the converter tests and
 * by scripts/busy-fixture, which writes it as real Access files. Never put
 * real company data here.
 */
// A made-up Busy company shaped like the tables in db1YYYY.bds files.
export const master = (
  Code: number,
  MasterType: number,
  Name: string,
  ParentGrp = 0,
  extra: BusyRow = {}
): BusyRow => ({ Code, MasterType, Name, ParentGrp, CM1: 0, ...extra });

export const masters: BusyRow[] = [
  master(101, 1, 'Capital Account'),
  master(108, 1, 'Profit & Loss'),
  master(111, 1, 'Cash-in-hand'),
  master(112, 1, 'Bank Accounts'),
  master(116, 1, 'Sundry Debtors'),
  master(117, 1, 'Sundry Creditors'),
  master(118, 1, 'Duties & Taxes'),
  master(122, 1, 'Purchase'),
  master(123, 1, 'Sale'),
  master(125, 1, 'Expenses (Indirect/Admn.)'),
  master(200, 1, 'Branch Debtors', 116),
  master(1001, 2, 'Cash', 111),
  master(1002, 2, 'Union Bank', 112),
  master(1003, 2, 'Sales', 123),
  master(1004, 2, 'Purchase', 122),
  master(1005, 2, 'CGST', 118),
  master(1006, 2, 'SGST', 118),
  master(1007, 2, 'Asha Traders', 200),
  master(1008, 2, 'Profit & Loss', 108),
  master(1009, 2, 'Office Rent Paid', 125),
  master(1010, 2, 'Capital Fund', 101),
  master(1011, 2, 'Mehta Steel', 117),
  master(1012, 2, 'SGST Input @9%', 118),
  master(1013, 2, 'CGST Output (RCM)', 118),
  master(2001, 8, 'Pcs.'),
  master(2002, 8, 'Kgs.'),
  master(3001, 5, 'Hardware'),
  master(3002, 5, 'Bolts', 3001),
  master(4001, 6, 'Steel Bolt', 3002, { CM1: 2001, HSNCode: '7318' }),
  master(4002, 6, 'Wire', 3001, { CM1: 2002, HSNCode: '7217' }),
  master(5056, 56, 'Rajasthan'),
];

export const addresses: BusyRow[] = [
  {
    MasterCode: 1007,
    Address1: '12 Market Road',
    Address2: 'गांधी चौक',
    GSTNo: '08abcde1234f1z5',
    StateCodeLong: 5056,
    PINCode: '333001',
    Mobile: '9000000000',
    ITPAN: 'ABCDE1234F',
  },
];

export const ledgerLine = (
  VchCode: number,
  SrNo: number,
  code: number,
  v: number
) => ({
  VchCode,
  RecType: 1,
  SrNo,
  MasterCode1: code,
  Value1: v,
});

export const year2023: BusyYear = {
  file: 'db12023.bds',
  yearStart: '2023-04-01',
  masters,
  addresses,
  folio: [
    { MasterCode: 1001, D1: -5000 },
    { MasterCode: 1010, D1: 5000 },
    { MasterCode: 4001, D1: 10, D3: 500 },
  ],
  vouchers: [
    {
      VchCode: 1,
      VchType: 9,
      Date: new Date('2023-05-10'),
      VchNo: ' 1/23 ',
      MasterCode1: 1007,
    },
    {
      VchCode: 2,
      VchType: 14,
      Date: new Date('2023-05-20'),
      VchNo: '',
      MasterCode1: 1007,
    },
    {
      VchCode: 3,
      VchType: 19,
      Date: new Date('2023-06-01'),
      VchNo: '',
      MasterCode1: 1001,
    },
    {
      VchCode: 4,
      VchType: 15,
      Date: new Date('2023-06-02'),
      VchNo: '',
      MasterCode1: 1002,
    },
    {
      VchCode: 5,
      VchType: 12,
      Date: new Date('2023-06-03'),
      VchNo: 'SO-1',
      MasterCode1: 1007,
    },
  ],
  lines: [
    ledgerLine(1, 1, 1007, -1180),
    ledgerLine(1, 2, 1003, 1000),
    ledgerLine(1, 3, 1005, 90),
    ledgerLine(1, 4, 1006, 90),
    {
      VchCode: 1,
      RecType: 2,
      SrNo: 1,
      MasterCode1: 4001,
      Value1: -10,
      Value3: -1000,
      D2: 100,
      CM2: 2001,
    },
    // A bill sundry line; its posting is already in the ledger lines.
    { VchCode: 1, RecType: 3, SrNo: 1, MasterCode1: 9999, Value1: 180 },
    ledgerLine(2, 1, 1002, -1180),
    ledgerLine(2, 2, 1007, 1180),
    { ...ledgerLine(3, 1, 1009, -300), ShortNar: 'June rent' },
    ledgerLine(3, 2, 1001, 300),
    ledgerLine(4, 1, 1002, -1000),
    ledgerLine(4, 2, 1001, 1000),
    {
      VchCode: 5,
      RecType: 2,
      SrNo: 1,
      MasterCode1: 4002,
      Value1: -2.5,
      Value3: -250,
      D2: 100,
      CM2: 2002,
    },
  ],
  otherInfo: [{ VchCode: 1, Narration1: 'Bolts sold', Narration2: '' }],
};

export const year2024: BusyYear = {
  file: 'db12024.bds',
  yearStart: '2024-04-01',
  masters,
  addresses,
  folio: [
    { MasterCode: 1001, D1: -3700 },
    // Busy's carried balance differs from what the vouchers give (-2180).
    { MasterCode: 1002, D1: -2000 },
    { MasterCode: 1010, D1: 5000 },
    { MasterCode: 1008, D1: -910 },
  ],
  vouchers: [
    {
      VchCode: 1,
      VchType: 2,
      Date: new Date('2024-06-01'),
      VchNo: '',
      MasterCode1: 1011,
    },
  ],
  lines: [
    ledgerLine(1, 1, 1004, -500),
    ledgerLine(1, 2, 1005, -45),
    ledgerLine(1, 3, 1012, -45),
    ledgerLine(1, 4, 1011, 590),
    {
      VchCode: 1,
      RecType: 2,
      SrNo: 1,
      MasterCode1: 4002,
      Value1: 5,
      Value3: 500,
      D2: 100,
      CM2: 2002,
    },
  ],
  otherInfo: [{ VchCode: 1, PurchaseBillNo: 'MS-77' }],
};

export const company = {
  companyName: 'Demo Hardware',
  years: [year2024, year2023],
};
