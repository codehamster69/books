import test from 'tape';
import { withConfigFile } from 'utils/configFiles';

const original = {
  id: 'abc123',
  companyName: 'Asha Traders',
  dbPath: '/books/Asha Traders.books.db',
  openCount: 4,
};

test('a restored copy is listed next to the original company', (t) => {
  const restored = { ...original, dbPath: '/books/Asha Traders (2).books.db' };
  t.deepEqual(withConfigFile([original], restored), [original, restored]);
  t.end();
});

test('opening a listed company updates its entry in place', (t) => {
  const other = { ...original, id: 'other', dbPath: '/books/Other.books.db' };
  const renamed = { ...original, companyName: 'Asha & Sons', openCount: 5 };
  t.deepEqual(withConfigFile([original, other], renamed), [renamed, other]);
  t.end();
});
