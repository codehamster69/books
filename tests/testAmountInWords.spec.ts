import { getAmountInWords } from 'src/utils/amountInWords';
import test from 'tape';

test('amount in words', (t) => {
  t.equal(getAmountInWords(0), 'Rupees Zero only');
  t.equal(
    getAmountInWords(125000.5),
    'Rupees One Lakh Twenty Five Thousand and Fifty Paisa only'
  );
  t.equal(
    getAmountInWords(1180),
    'Rupees One Thousand One Hundred And Eighty only'
  );
  t.equal(getAmountInWords(100005), 'Rupees One Lakh Five only');
  t.equal(
    getAmountInWords(23450000000),
    'Rupees Two Thousand Three Hundred And Forty Five Crore only'
  );
  t.equal(
    getAmountInWords(1250000.98, 'USD'),
    'USD One Million Two Hundred And Fifty Thousand and 98/100 only'
  );
  t.end();
});
