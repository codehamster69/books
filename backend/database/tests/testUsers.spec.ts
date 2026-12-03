import knexFactory from 'knex';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  addUser,
  authenticate,
  createUserTable,
  hashPassword,
  LOCKOUT_MS,
  MAX_FAILED_ATTEMPTS,
  verifyPassword,
} from '../users';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

async function rejects(
  t: test.Test,
  promise: Promise<unknown>,
  pattern: RegExp,
  message: string
) {
  try {
    await promise;
    t.fail(`${message}: did not throw`);
  } catch (error) {
    t.match(String((error as Error).message), pattern, message);
  }
}

async function newInvoice(values: Record<string, unknown> = {}) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Buyer',
    account: 'Debtors',
    date: '2026-04-15',
    items: [{ item: 'Pen', quantity: 1, rate: 100 }],
    ...values,
  });
  await doc.sync();
  return doc;
}

test('password hashing round-trip', async (t) => {
  const stored = await hashPassword('correct horse');
  t.match(stored, /^scrypt\$32768\$8\$1\$/, 'scrypt with stated cost');
  t.ok(await verifyPassword('correct horse', stored), 'right password');
  t.notOk(await verifyPassword('wrong horse', stored), 'wrong password');
  t.notOk(await verifyPassword('x', 'garbage'), 'malformed hash');
  t.notEqual(stored, await hashPassword('correct horse'), 'salted');
});

test('lockout after five wrong passwords, for one minute', async (t) => {
  const knex = knexFactory({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await createUserTable(knex);
  await addUser(knex, { username: 'amit', password: 'secret1', role: 'Admin' });
  const now = Date.parse('2026-04-01T10:00:00Z');
  for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
    await rejects(
      t,
      authenticate(knex, 'amit', 'nope', now),
      /Wrong/,
      `try ${i + 1}`
    );
  }
  await rejects(
    t,
    authenticate(knex, 'amit', 'secret1', now + 1000),
    /Too many/,
    'locked even with the right password'
  );
  const session = await authenticate(
    knex,
    'AMIT',
    'secret1',
    now + LOCKOUT_MS + 1
  );
  t.equal(
    session.username,
    'amit',
    'unlocked after a minute, case-insensitive'
  );
  await knex.destroy();
});

test('a company with no users opens and writes as before', async (t) => {
  t.deepEqual(await fyo.db.authStatus(), { hasUsers: false, user: null });
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: 'Pen', rate: 100, for: 'Both' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Buyer', role: 'Customer' })
    .sync();
  t.ok(
    await fyo.db.exists(ModelNameEnum.Party, 'Buyer'),
    'write without login'
  );
});

test('the first user must be an Admin and is signed in', async (t) => {
  await rejects(
    t,
    fyo.db.addUser({ username: 'riya', password: 'secret1', role: 'Viewer' }),
    /first user must be an Admin/,
    'non-admin first user refused'
  );
  await fyo.db.addUser({
    username: 'admin',
    password: 'secret1',
    role: 'Admin',
  });
  const status = await fyo.db.authStatus();
  t.equal(status.hasUsers, true);
  t.equal(status.user?.username, 'admin', 'first admin signed in');

  for (const [username, role] of [
    ['acc', 'Accountant'],
    ['entry', 'Data Entry'],
    ['view', 'Viewer'],
  ] as const) {
    await fyo.db.addUser({ username, password: 'secret1', role });
  }
  t.equal((await fyo.db.listUsers()).length, 4);
  t.notOk(
    JSON.stringify(await fyo.db.listUsers()).includes('scrypt'),
    'listing never returns password hashes'
  );
  await rejects(
    t,
    fyo.db.updateUser('admin', { role: 'Viewer' }),
    /At least one active Admin/,
    'the last Admin cannot be demoted'
  );
});

test('signed out: no reads and no writes', async (t) => {
  await fyo.db.logout();
  await rejects(
    t,
    fyo.db.getAll(ModelNameEnum.Party),
    /Sign in/,
    'read refused'
  );
  await rejects(t, fyo.db.verifyAuditLog(), /Sign in/, 'bespoke read refused');
  await rejects(
    t,
    fyo.db.login('admin', 'bad'),
    /Wrong username/,
    'bad password'
  );
});

test('Viewer reads but cannot write', async (t) => {
  await fyo.db.login('view', 'secret1');
  t.ok((await fyo.db.getAll(ModelNameEnum.Party)).length, 'can read');
  await rejects(
    t,
    fyo.doc
      .getNewDoc(ModelNameEnum.Party, { name: 'X', role: 'Customer' })
      .sync(),
    /Viewer users cannot change the books/,
    'cannot create a party'
  );
  await rejects(t, fyo.db.listUsers(), /Only an Admin/, 'cannot list users');
});

test('Data Entry: drafts only', async (t) => {
  await fyo.db.login('entry', 'secret1');
  const draft = await newInvoice();
  t.ok(
    await fyo.db.exists(ModelNameEnum.SalesInvoice, draft.name),
    'creates a draft'
  );
  await draft.set('items', [{ item: 'Pen', quantity: 2, rate: 100 }]);
  await draft.sync();
  t.pass('edits its draft');
  await rejects(t, draft.submit(), /cannot submit or cancel/, 'cannot submit');
  await rejects(
    t,
    fyo.doc
      .getNewDoc(ModelNameEnum.Party, { name: 'Y', role: 'Customer' })
      .sync(),
    /cannot change Party/,
    'cannot create masters'
  );
  await rejects(
    t,
    fyo.singles.AccountingSettings!.setAndSync(
      'roundOffAccount',
      'Rounded Off'
    ),
    /cannot change settings/,
    'cannot change settings'
  );
});

test('Accountant: vouchers yes, settings and users no', async (t) => {
  await fyo.db.login('acc', 'secret1');
  const invoice = await newInvoice();
  await invoice.submit();
  t.ok(invoice.submitted, 'submits');
  await invoice.cancel();
  t.ok(invoice.cancelled, 'cancels');

  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await rejects(
    t,
    settings.setAndSync('enableDiscounting', !settings.enableDiscounting),
    /Accountant users cannot change settings/,
    'cannot change settings'
  );
  await rejects(
    t,
    fyo.db.addUser({ username: 'z', password: 'secret1', role: 'Admin' }),
    /Only an Admin/,
    'cannot add users'
  );

  const [last] = await fyo.db.getAll('AuditLog', {
    fields: ['user', 'schemaName'],
    orderBy: 'seq',
    order: 'desc',
    limit: 1,
  });
  t.equal(last.user, 'acc', 'audit log records the signed-in user');
});

test('change own password', async (t) => {
  await rejects(
    t,
    fyo.db.changePassword('wrong', 'newpass1'),
    /Wrong/,
    'needs current password'
  );
  await fyo.db.changePassword('secret1', 'newpass1');
  await fyo.db.logout();
  await fyo.db.login('acc', 'newpass1');
  t.pass('signs in with the new password');
  await fyo.db.logout();
  await fyo.db.login('admin', 'secret1');
});

closeTestFyo(fyo, __filename);
