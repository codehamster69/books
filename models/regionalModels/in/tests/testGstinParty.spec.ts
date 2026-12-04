import test from 'tape';
import { ModelNameEnum } from 'models/types';
import type { Party } from 'models/regionalModels/in/Party';
import { setGstinLookup } from 'regional/in/gstin';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { suggestTaxForHsn } from 'models/baseModels/Item/Item';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const GSTIN = '27AAPFU0939F1ZV';
const details = {
  gstin: GSTIN,
  legalName: 'UNIQUE TRADERS LLP',
  tradeName: 'Unique Traders',
  status: 'Active',
  taxpayerType: 'Regular',
  constitution: 'Limited Liability Partnership',
  registeredOn: '2017-07-01',
  address: {
    line1: 'Shop 4, Sai Plaza',
    line2: 'MG Road, Andheri',
    city: 'Mumbai',
    state: 'Maharashtra',
    pincode: '400053',
  },
  checkedAt: '2026-12-04T08:00:00.000Z',
};

test('flags a wrong check character without refusing it', async (t) => {
  const party = fyo.doc.getNewDoc(ModelNameEnum.Party, {
    name: 'Checksum Party',
    gstType: 'Registered Regular',
  }) as Party;
  await party.set('gstin', '27AAPFU0939F1ZW');
  t.equal(party.gstin, '27AAPFU0939F1ZW');
  t.ok(/probably mistyped/.test(String(party.gstStatus)));
  t.end();
});

test('flags a malformed GSTIN with a suggestion', async (t) => {
  const party = fyo.doc.getNewDoc(ModelNameEnum.Party, {
    name: 'Typo Party',
    gstType: 'Registered Regular',
  }) as Party;
  await party.set('gstin', '27AAPFUO939F1ZV');
  t.ok(/Did you mean 27AAPFU0939F1ZV/.test(String(party.gstStatus)));
  t.end();
});

test('fills name, legal name, status and address from the lookup', async (t) => {
  const asked: string[] = [];
  setGstinLookup((gstin) => {
    asked.push(gstin);
    return Promise.resolve({ found: true, details });
  });
  const party = fyo.doc.getNewDoc(ModelNameEnum.Party, {
    gstType: 'Registered Regular',
  }) as Party;
  await party.set('gstin', GSTIN.toLowerCase());
  await party.gstLookup;
  t.deepEqual(asked, [GSTIN]);
  t.equal(party.name, 'Unique Traders');
  t.equal(party.gstLegalName, 'UNIQUE TRADERS LLP');
  t.ok(String(party.gstStatus).startsWith('Active'));
  t.equal(party.pan, 'AAPFU0939F');
  t.equal(party.get('address'), GSTIN);
  const address = await fyo.doc.getDoc(ModelNameEnum.Address, GSTIN);
  t.equal(address.get('city'), 'Mumbai');
  t.equal(address.get('state'), 'Maharashtra');
  t.equal(address.get('postalCode'), '400053');
  await party.sync();
  t.equal(party.gstin, GSTIN, 'saved in capitals');
  t.end();
});

test('keeps what the user typed and reports offline', async (t) => {
  setGstinLookup(() => Promise.resolve({ error: 'no internet connection' }));
  const party = fyo.doc.getNewDoc(ModelNameEnum.Party, {
    name: 'My Name For Them',
    gstType: 'Registered Regular',
  }) as Party;
  await party.set('gstin', GSTIN);
  await party.gstLookup;
  t.equal(party.name, 'My Name For Them');
  t.ok(/no internet/.test(String(party.gstStatus)));

  setGstinLookup(() => Promise.resolve({ found: true, details }));
  await party.fetchGstDetails();
  t.equal(party.name, 'My Name For Them', 'typed name not overwritten');
  t.equal(party.get('address'), GSTIN, 'existing address reused');
  setGstinLookup(undefined);
  t.end();
});

test('suggests the tax your other items with that HSN use', async (t) => {
  const taxes = (
    await fyo.db.getAllRaw(ModelNameEnum.Tax, { fields: ['name'] })
  ).map((r) => r.name as string);
  t.ok(taxes.length > 0, 'test company has tax templates');
  const tax = taxes[0];
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Laptop A',
      hsnCode: '84713010',
      tax,
      rate: 100,
    })
    .sync();

  const item = fyo.doc.getNewDoc(ModelNameEnum.Item, { name: 'Laptop B' });
  t.equal(await suggestTaxForHsn(item, '84713010'), tax, 'same code');
  t.equal(await suggestTaxForHsn(item, '84719000'), tax, 'same heading');
  t.equal(await suggestTaxForHsn(item, '10011900'), null, 'no history');

  await item.set('hsnCode', '84713010');
  t.equal(item.get('tax'), tax, 'filled on picking the code');
  t.ok(String(item.get('hsnDescription')).length > 0, 'description shown');
  t.end();
});

closeTestFyo(fyo, __filename);
