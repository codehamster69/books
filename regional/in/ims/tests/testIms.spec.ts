import test from 'tape';
import {
  buildIms,
  choiceProblem,
  ImsChoice,
  initialChoice,
  isChanged,
  withAction,
} from '../buildIms';
import { imsBookRange, matchIms } from '../matchIms';
import { ImsRecord, ImsSection, imsSections, parseIms } from '../parseIms';
import { suggestIms } from '../suggest';
import type { BookPurchaseDocument } from '../../gstr2b/matchGstr2b';

const supplier = '29AABCA1234A1Z5';
const gstin = '29AAAAA0000A1Z5';

const common = {
  stin: supplier,
  tradenm: 'Alpha Traders',
  val: 1180,
  action: 'N',
  pos: '29',
  txval: 1000,
  iamt: 0,
  camt: 90,
  samt: 90,
  cess: 0,
  srcform: 'R1',
  rtnprd: '042026',
  srcfilstatus: 'Filed',
  supFilingDt: '11-05-2026',
  ispendactblocked: 'N',
  isRemarksBlocked: 'N',
  isEdit: 'N',
};
const itc = { itcRedReqBlocked: 'N' };
const invoice = { inum: 'INV/001', inv_typ: 'R', idt: '10-04-2026' };
const note = { nt_num: 'CN-7', inv_typ: 'R', nt_dt: '15-04-2026' };

function details(): Record<ImsSection, object[]> {
  return {
    b2b: [
      { ...common, ...invoice },
      { ...common, ...invoice, inum: 'INV/002', ispendactblocked: 'Y' },
    ],
    b2ba: [
      {
        ...common,
        ...invoice,
        ...itc,
        inum: 'INV/003A',
        oinum: 'INV/003',
        oidt: '01-04-2026',
      },
    ],
    b2bdn: [{ ...common, ...note, nt_num: 'DN-1' }],
    b2bdna: [
      {
        ...common,
        ...note,
        ...itc,
        nt_num: 'DN-2A',
        ont_num: 'DN-2',
        ont_dt: '02-04-2026',
      },
    ],
    b2bcn: [{ ...common, ...note, ...itc, ispendactblocked: 'Y' }],
    b2bcna: [
      {
        ...common,
        ...note,
        ...itc,
        nt_num: 'CN-8A',
        ont_num: 'CN-8',
        ont_dt: '03-04-2026',
      },
    ],
    ecom: [{ ...common, inum: 'E-1', idt: '05-04-2026' }],
    ecoma: [
      {
        ...common,
        ...itc,
        inum: 'E-2A',
        idt: '06-04-2026',
        oinum: 'E-2',
        oidt: '04-04-2026',
      },
    ],
  };
}

const file = () => parseIms({ rtin: gstin, imsDetails: details() });

const find = (records: ImsRecord[], section: ImsSection) =>
  records.find((r) => r.section === section)!;

const choose = (record: ImsRecord, change: Partial<ImsChoice>): ImsChoice => ({
  ...withAction(record, initialChoice(record), change.action ?? 'A')!,
  ...change,
});

test('IMS: the portal file is read, unknown sections counted', (t) => {
  const parsed = parseIms({
    rtin: gstin,
    imsDetails: { ...details(), impg: [{}, {}] },
  });
  t.equal(parsed.records.length, 9);
  t.deepEqual(parsed.unknownSections, [{ name: 'impg', count: 2 }]);
  const cn = find(parsed.records, 'b2bcna');
  t.equal(cn.docType, 'Credit Note');
  t.equal(cn.number, 'CN-8A');
  t.equal(cn.originalNumber, 'CN-8');
  t.equal(cn.originalDate, '2026-04-03');
  t.equal(cn.date, '2026-04-15');
  t.equal(parsed.records[0].pendingBlocked, false);
  t.equal(parsed.records[1].pendingBlocked, true);
  t.throws(() => parseIms({ data: { rtnprd: '042026' } }), /not an IMS file/);
  t.throws(() => parseIms({ rtin: 'X', imsDetails: {} }), /not valid/);
  t.end();
});

function book(
  name: string,
  number: string,
  date: string,
  extra: Partial<BookPurchaseDocument> = {}
): BookPurchaseDocument {
  return {
    name,
    party: 'Alpha Traders',
    gstin: supplier,
    docType: 'Invoice',
    number,
    date,
    taxable: '1000',
    igst: '0',
    cgst: '90',
    sgst: '90',
    cess: '0',
    ...extra,
  };
}

test('IMS: matching and suggestions', (t) => {
  const { records } = file();
  const matches = matchIms(records, [
    book('P1', 'inv-1', '2026-04-10'),
    book('P2', 'INV/002', '2026-04-10', { cgst: '81', sgst: '81' }),
    book('P3', 'DN-1', '2026-04-15'),
  ]);
  const suggestion = (r: ImsRecord) => suggestIms(r, matches.get(r.id)!);
  t.equal(matches.get('b2b-0')!.status, 'Matched');
  t.equal(suggestion(records[0]).action, 'A');
  t.equal(matches.get('b2b-1')!.status, 'Mismatch');
  t.equal(suggestion(records[1]).action, undefined, 'pending is blocked');
  t.equal(matches.get('b2bdn-0')!.status, 'Matched', 'debit note = bill');
  const missing = find(records, 'ecom');
  t.equal(matches.get(missing.id)!.status, 'Missing in books');
  t.equal(suggestion(missing).action, 'P');
  t.ok(
    records.every((r) => ['A', 'P', undefined].includes(suggestion(r).action)),
    'reject is never suggested'
  );
  t.deepEqual(imsBookRange(records, '2026-12-22'), {
    fromDate: '2026-03-01',
    toDate: '2026-12-22',
  });
  t.end();
});

const base = {
  stin: supplier,
  val: 1180,
  pos: '29',
  txval: 1000,
  iamt: 0,
  camt: 90,
  samt: 90,
  cess: 0,
};
const tail = {
  srcform: 'R1',
  rtnprd: '042026',
  srcfilstatus: 'Filed',
  ispendactblocked: 'N',
  isRemarksBlocked: 'N',
};

test('IMS: the upload file for each of the eight sections', (t) => {
  const { records } = file();
  const choices = new Map<string, ImsChoice>();
  for (const section of imsSections) {
    const record = find(records, section);
    choices.set(record.id, choose(record, { action: 'A' }));
  }
  // The second B2B record is left as it was.
  choices.set('b2b-1', initialChoice(records[1]));
  const { rtin, reqtyp, invdata } = buildIms(gstin, records, choices);
  t.equal(rtin, gstin);
  t.equal(reqtyp, 'SAVE');
  t.deepEqual(Object.keys(invdata), [...imsSections]);
  t.equal(invdata.b2b!.length, 1, 'unchanged record left out');

  const end = { ...tail, isEdit: 'N' };
  const itcEnd = { ...tail, itcRedReqBlocked: 'N', isEdit: 'N' };
  const act = { ...base, action: 'A' };
  const yes = { itcRedReq: 'Y' };
  const inv = { inv_typ: 'R', idt: '10-04-2026' };
  const nt = { inv_typ: 'R', nt_dt: '15-04-2026' };
  t.deepEqual(invdata.b2b![0], { ...act, ...inv, inum: 'INV/001', ...end });
  t.deepEqual(invdata.b2ba![0], {
    ...act,
    ...inv,
    ...yes,
    inum: 'INV/003A',
    oinum: 'INV/003',
    oidt: '01-04-2026',
    ...itcEnd,
  });
  t.deepEqual(invdata.b2bdn![0], { ...act, ...nt, nt_num: 'DN-1', ...end });
  t.deepEqual(invdata.b2bdna![0], {
    ...act,
    ...nt,
    ...yes,
    nt_num: 'DN-2A',
    ont_num: 'DN-2',
    ont_dt: '02-04-2026',
    ...itcEnd,
  });
  t.deepEqual(invdata.b2bcn![0], {
    ...act,
    ...nt,
    ...yes,
    nt_num: 'CN-7',
    ...itcEnd,
    ispendactblocked: 'Y',
  });
  t.deepEqual(invdata.b2bcna![0], {
    ...act,
    ...nt,
    ...yes,
    nt_num: 'CN-8A',
    ont_num: 'CN-8',
    ont_dt: '03-04-2026',
    ...itcEnd,
  });
  t.deepEqual(invdata.ecom![0], {
    ...act,
    inum: 'E-1',
    idt: '05-04-2026',
    ...end,
  });
  t.deepEqual(invdata.ecoma![0], {
    ...act,
    ...yes,
    inum: 'E-2A',
    idt: '06-04-2026',
    oinum: 'E-2',
    oidt: '04-04-2026',
    ...itcEnd,
  });
  t.deepEqual(
    Object.keys(invdata.b2bcna![0]).slice(0, 6),
    ['ont_num', 'ont_dt', 'stin', 'nt_num', 'inv_typ', 'nt_dt'],
    'keys in the tool order'
  );
  t.end();
});

test('IMS: what the tool refuses', (t) => {
  const { records } = file();
  const cn = find(records, 'b2bcn');
  t.equal(withAction(cn, initialChoice(cn), 'P'), undefined);
  const pending: ImsChoice = { ...initialChoice(cn), action: 'P' };
  t.ok(choiceProblem(cn, pending), 'blocked pending');
  t.throws(
    () => buildIms(gstin, records, new Map([[cn.id, pending]])),
    /pending/
  );
  t.throws(() => buildIms(gstin, records, new Map()), /Nothing/);

  const declared = { igst: '', cgst: '45', sgst: '45', cess: '' };
  const problem = (change: Partial<ImsChoice>) =>
    choiceProblem(cn, choose(cn, change));
  t.equal(problem({}), null);
  t.ok(problem({ itcReduce: 'N' }), '"No" needs remarks');
  t.equal(problem({ itcReduce: 'N', remarks: 'never claimed' }), null);
  t.ok(problem({ remarks: 'x' }), 'no remarks on a plain accept');
  t.ok(problem({ declared }), 'declared amounts need remarks');
  t.equal(problem({ declared, remarks: 'part' }), null);
  t.ok(problem({ declared: { ...declared, sgst: '44' }, remarks: 'x' }));
  t.ok(
    problem({ declared: { ...declared, cgst: '91', sgst: '91' }, remarks: 'x' })
  );
  t.ok(problem({ declared: { ...declared, igst: '1' }, remarks: 'x' }));
  t.ok(problem({ action: 'R', remarks: 'a'.repeat(251) }));

  const json = buildIms(
    gstin,
    records,
    new Map([[cn.id, choose(cn, { declared, remarks: 'part\nclaim' })]])
  ).invdata.b2bcn![0];
  t.equal(json.declCgst, 45);
  t.equal(json.declSgst, 45);
  t.equal(json.remarks, 'part claim');
  t.notOk('declIgst' in json);

  const inv = records[0];
  const rejected = choose(inv, { action: 'R', remarks: 'not ours' });
  t.equal(choiceProblem(inv, rejected), null);
  t.equal(withAction(inv, rejected, 'A')!.remarks, '');
  t.notOk(isChanged(inv, withAction(inv, rejected, 'N')!));
  t.end();
});
