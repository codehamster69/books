import test from 'tape';
import {
  formatIndianFigures,
  getChequeAmountInWords,
  getChequeDateDigits,
  getDaysToChequeDate,
  integerToIndianWords,
  isChequeDateInFuture,
} from '../cheque';

test('integerToIndianWords uses lakh and crore', (t) => {
  t.equal(integerToIndianWords(0), 'Zero');
  t.equal(integerToIndianWords(7), 'Seven');
  t.equal(integerToIndianWords(15), 'Fifteen');
  t.equal(integerToIndianWords(90), 'Ninety');
  t.equal(integerToIndianWords(101), 'One Hundred One');
  t.equal(integerToIndianWords(1000), 'One Thousand');
  t.equal(
    integerToIndianWords(120500),
    'One Lakh Twenty Thousand Five Hundred'
  );
  t.equal(
    integerToIndianWords(12345678),
    'One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight'
  );
  t.equal(integerToIndianWords(2500000000), 'Two Hundred Fifty Crore');
  t.end();
});

test('getChequeAmountInWords', (t) => {
  t.equal(getChequeAmountInWords(5000), 'Rupees Five Thousand Only');
  t.equal(
    getChequeAmountInWords(120500.5),
    'Rupees One Lakh Twenty Thousand Five Hundred and Fifty Paise Only'
  );
  t.equal(getChequeAmountInWords(0.07), 'Rupees Zero and Seven Paise Only');
  t.equal(getChequeAmountInWords(19.999), 'Rupees Twenty Only', 'rounds paise');
  t.end();
});

test('formatIndianFigures', (t) => {
  t.equal(formatIndianFigures(500), '500.00');
  t.equal(formatIndianFigures(1500), '1,500.00');
  t.equal(formatIndianFigures(120500.5), '1,20,500.50');
  t.equal(formatIndianFigures(12345678.9), '1,23,45,678.90');
  t.end();
});

test('getChequeDateDigits', (t) => {
  t.deepEqual(getChequeDateDigits(new Date(2026, 2, 5)), [
    '0',
    '5',
    '0',
    '3',
    '2',
    '0',
    '2',
    '6',
  ]);
  t.end();
});

test('post-dated cheque dates', (t) => {
  const today = new Date(2026, 11, 3, 18, 0);
  t.equal(getDaysToChequeDate(new Date(2026, 11, 10), today), 7);
  t.equal(getDaysToChequeDate(new Date(2026, 11, 3), today), 0);
  t.equal(getDaysToChequeDate(new Date(2026, 10, 30), today), -3);
  t.ok(isChequeDateInFuture(new Date(2026, 11, 4), today));
  t.notOk(isChequeDateInFuture(new Date(2026, 11, 3, 23, 59), today));
  t.end();
});
