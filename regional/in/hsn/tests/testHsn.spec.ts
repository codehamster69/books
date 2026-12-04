import test from 'tape';
import { getHsnEntry, readableHsnDescription, searchHsn } from '..';
import data from '../hsn-sac.json';

test('bundled HSN/SAC master is the GST portal list', (t) => {
  t.ok(data.hsn.length > 20000, `${data.hsn.length} HSN codes`);
  t.ok(data.sac.length > 600, `${data.sac.length} SAC codes`);
  t.ok(
    data.hsn.every(([code]) => /^\d{2}(\d{2}){0,3}$/.test(code)),
    'HSN codes are 2, 4, 6 or 8 digits, leading zeros kept'
  );
  t.ok(
    data.sac.every(([code]) => /^99\d{0,4}$/.test(code)),
    'SAC codes start 99'
  );
  t.end();
});

test('searches by code prefix, shortest first', async (t) => {
  const found = await searchHsn('8471');
  t.equal(found[0].code, '8471');
  t.ok(found.every((e) => e.code.startsWith('8471')));
  t.equal((await searchHsn('0101'))[0].code, '0101', 'leading zero kept');
  t.equal((await searchHsn('9983', 5))[0].kind, 'SAC');
  t.equal((await searchHsn('8471', 3)).length, 3, 'respects the limit');
  t.end();
});

test('searches by words in the description', async (t) => {
  const horses = await searchHsn('live horses');
  t.ok(horses.length > 0);
  t.ok(
    horses.every(
      (e) => /live/i.test(e.description) && /horses/i.test(e.description)
    )
  );
  const legal = await searchHsn('legal services');
  t.ok(
    legal.some((e) => e.kind === 'SAC'),
    'finds services too'
  );
  t.deepEqual(await searchHsn('zzqqxx'), []);
  t.equal((await searchHsn('laptop'))[0].code, '847130', 'everyday word alias');
  t.ok((await searchHsn('mobile phone'))[0].code.startsWith('8517'));
  t.deepEqual(await searchHsn('   '), []);
  t.end();
});

test('looks up one code and makes it readable', async (t) => {
  const entry = await getHsnEntry('0101');
  t.equal(entry?.kind, 'HSN');
  t.equal(readableHsnDescription('LIVE HORSES.'), 'Live horses.');
  t.equal(
    readableHsnDescription('Construction services'),
    'Construction services'
  );
  t.equal(await getHsnEntry('0000'), undefined, 'unknown code');
  t.end();
});
