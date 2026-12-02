import type { OptionField } from 'schemas/types';
import {
  getDisplayKeys,
  isFunctionKey,
  voucherShortcuts,
} from 'src/utils/shortcutRegistry';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

test('voucher keys follow Tally: F4 to F9, Ctrl+F8 and Ctrl+F9', (t) => {
  const keys = voucherShortcuts.map((v) => getDisplayKeys(v).join('+'));
  t.deepEqual(
    keys,
    ['F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'ctrl+F8', 'ctrl+F9'],
    'keys in Tally order'
  );
  t.equal(new Set(keys).size, keys.length, 'no two vouchers share a key');
  t.equal(
    new Set(voucherShortcuts.map((v) => v.id)).size,
    voucherShortcuts.length,
    'ids are unique'
  );
  t.end();
});

test('every voucher key opens a real doctype with valid preset values', (t) => {
  for (const voucher of voucherShortcuts) {
    const schema = fyo.schemaMap[voucher.schemaName];
    t.ok(schema, `${voucher.id}: ${voucher.schemaName} exists`);
    for (const [fieldname, value] of Object.entries(voucher.initData)) {
      const field = schema?.fields.find((f) => f.fieldname === fieldname) as
        | OptionField
        | undefined;
      const options = field?.options?.map((o) => o.value) ?? [];
      t.ok(
        options.includes(value),
        `${voucher.id}: ${fieldname} "${value}" is a valid option`
      );
    }
    t.ok(voucher.label(), `${voucher.id} has a label`);
  }
  t.end();
});

test('only function keys bypass text fields', (t) => {
  for (const code of ['F1', 'F4', 'F9', 'F12']) {
    t.ok(isFunctionKey(code), `${code} is a function key`);
  }
  for (const code of ['F13', 'KeyF', 'Digit4', 'Enter', 'F']) {
    t.notOk(isFunctionKey(code), `${code} is not`);
  }
  t.end();
});

closeTestFyo(fyo, __filename);
