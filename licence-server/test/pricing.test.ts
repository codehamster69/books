import { describe, expect, it } from 'vitest';
import {
  amountInWords,
  financialYear,
  indiaDate,
  invoiceNumber,
  quote,
  rupees,
  term,
} from '../src/pricing';

const plan = { id: 'year', name: 'Ledra (1 year)', price: 599900, months: 12 };

describe('pricing', () => {
  it('charges the launch price with CGST+SGST inside the seller state', () => {
    const q = quote(plan, 1, 0, 18, '27', '27');
    expect(q).toEqual({
      unit_price: 599900,
      quantity: 1,
      taxable: 599900,
      cgst: 53991,
      sgst: 53991,
      igst: 0,
      total: 707882,
    });
  });

  it('charges IGST to another state', () => {
    const q = quote(plan, 1, 0, 18, '27', '24');
    expect(q.igst).toBe(107982);
    expect(q.cgst + q.sgst).toBe(0);
    expect(q.total).toBe(707882);
  });

  it('applies partner discount per licence', () => {
    const q = quote(plan, 3, 20, 18, '27', '24');
    expect(q.unit_price).toBe(479920);
    expect(q.taxable).toBe(1439760);
    expect(q.total).toBe(1439760 + Math.round(1439760 * 0.18));
  });

  it('numbers invoices within GST limits', () => {
    expect(financialYear('2026-12-04')).toBe('26-27');
    expect(financialYear('2027-03-31')).toBe('26-27');
    expect(financialYear('2027-04-01')).toBe('27-28');
    expect(invoiceNumber('LED', '26-27', 7)).toBe('LED/26-27/00007');
    expect(() => invoiceNumber('LEDRA', '26-27', 7)).toThrow();
  });

  it('uses the India date', () => {
    expect(indiaDate(Date.parse('2026-12-03T19:00:00Z'))).toBe('2026-12-04');
  });

  it('renews from the end of the current key', () => {
    expect(term('2026-12-04', 12)).toEqual({
      issued: '2026-12-04',
      expires: '2027-12-03',
    });
    expect(term('2026-12-04', 12, '2027-01-31')).toEqual({
      issued: '2026-12-04',
      expires: '2028-01-31',
    });
    // Already expired: starts today.
    expect(term('2026-12-04', 12, '2026-11-01').expires).toBe('2027-12-03');
    expect(term('2026-12-04', 0).expires).toBeNull();
  });

  it('writes amounts the Indian way', () => {
    expect(rupees(707882)).toBe('7,078.82');
    expect(rupees(1234567800)).toBe('1,23,45,678.00');
    expect(amountInWords(707882)).toBe(
      'Rupees Seven Thousand Seventy Eight and Eighty Two Paise Only'
    );
    expect(amountInWords(1234567800)).toBe(
      'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Only'
    );
  });
});
