import test from 'tape';
import {
  defaultWhatsAppText,
  fillTemplate,
  getWhatsAppUrl,
  normalizeWhatsAppNumber,
  parseEmailList,
  safeFileName,
} from '../share';

test('fillTemplate fills known vars and blanks unknown ones', (t) => {
  const text = fillTemplate(defaultWhatsAppText, {
    party: 'Sharma Traders',
    docType: 'Sales Invoice',
    docName: 'SINV-1001',
    date: '03-12-2026',
    amount: '₹1,180.00',
    company: 'Ledra Demo',
  });
  t.equal(
    text,
    'Dear Sharma Traders, here is Sales Invoice SINV-1001 dated 03-12-2026 for ₹1,180.00.\n- Ledra Demo'
  );
  t.equal(fillTemplate('a {{ x }} b {{y}}', { x: '1' }), 'a 1 b ');
  t.equal(fillTemplate('line {{gone}}\nnext', {}), 'line\nnext');
  t.end();
});

test('normalizeWhatsAppNumber', (t) => {
  t.equal(normalizeWhatsAppNumber('98765 43210'), '919876543210');
  t.equal(normalizeWhatsAppNumber('098765-43210'), '919876543210');
  t.equal(normalizeWhatsAppNumber('+91 98765 43210'), '919876543210');
  t.equal(normalizeWhatsAppNumber('0091 98765 43210'), '919876543210');
  t.equal(normalizeWhatsAppNumber('+1 (415) 555-0100'), '14155550100');
  t.equal(normalizeWhatsAppNumber('12345'), '');
  t.equal(normalizeWhatsAppNumber(''), '');
  t.equal(normalizeWhatsAppNumber(undefined), '');
  t.end();
});

test('getWhatsAppUrl encodes the message', (t) => {
  t.equal(
    getWhatsAppUrl('9876543210', 'Bill & due: ₹10'),
    'https://wa.me/919876543210?text=Bill%20%26%20due%3A%20%E2%82%B910'
  );
  t.equal(getWhatsAppUrl('', 'hi'), 'https://wa.me/?text=hi');
  t.end();
});

test('parseEmailList', (t) => {
  t.deepEqual(parseEmailList('a@x.com, b@y.co.in; c@z.org'), [
    'a@x.com',
    'b@y.co.in',
    'c@z.org',
  ]);
  t.deepEqual(parseEmailList(''), []);
  t.equal(parseEmailList('a@x.com, not-an-email'), null);
  t.equal(parseEmailList('a@x'), null);
  t.end();
});

test('safeFileName', (t) => {
  t.equal(
    safeFileName('Sales Invoice SINV/1001: A*B'),
    'Sales Invoice SINV-1001- A-B'
  );
  t.equal(safeFileName('   '), 'document');
  t.end();
});
