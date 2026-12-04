import test from 'tape';
import {
  checkGstin,
  lookupGstin,
  normalizeGstin,
  setGstinLookup,
} from '../gstin';

test('checks a GSTIN offline', (t) => {
  const ok = checkGstin(' 27aapfu0939f1zv ');
  t.deepEqual(ok, {
    ok: true,
    gstin: '27AAPFU0939F1ZV',
    stateCode: '27',
    stateName: 'Maharashtra',
    pan: 'AAPFU0939F',
  });
  t.equal(normalizeGstin('27 AAPFU-0939F1ZV'), '27AAPFU0939F1ZV');

  const short = checkGstin('27AAPFU0939F1Z');
  t.ok(!short.ok && /15 characters/.test(short.reason));

  const typo = checkGstin('27AAPFU0939F1ZW');
  t.ok(!typo.ok && /mistyped/.test(typo.reason), 'wrong check character');

  const state = checkGstin('99AAPFU0939F1ZV');
  t.ok(!state.ok && /state code/.test(state.reason));

  const ocr = checkGstin('27AAPFUO939F1ZV');
  t.ok(
    !ocr.ok && ocr.suggestion === '27AAPFU0939F1ZV',
    'suggests O -> 0 repair'
  );
  t.end();
});

test('online lookup is pluggable and never throws', async (t) => {
  setGstinLookup(undefined);
  t.ok('error' in (await lookupGstin('27AAPFU0939F1ZV')));
  setGstinLookup(() => Promise.reject(new Error('offline')));
  t.deepEqual(await lookupGstin('27AAPFU0939F1ZV'), { error: 'offline' });
  setGstinLookup(undefined);
  t.end();
});
