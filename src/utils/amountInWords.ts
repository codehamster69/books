import { t } from 'fyo';
import { DEFAULT_CURRENCY } from 'fyo/utils/consts';

/** Rupees are counted in lakh and crore, other money in millions. */
export function getAmountInWords(total: number, currency = DEFAULT_CURRENCY) {
  const isRupees = currency === 'INR';
  const formattedTotal = Math.abs(total ?? 0).toFixed(2);

  const [integerPart, decimalPart] = formattedTotal.split('.');

  const ones = [
    '',
    t`One`,
    t`Two`,
    t`Three`,
    t`Four`,
    t`Five`,
    t`Six`,
    t`Seven`,
    t`Eight`,
    t`Nine`,
  ];

  const teens = [
    t`Ten`,
    t`Eleven`,
    t`Twelve`,
    t`Thirteen`,
    t`Fourteen`,
    t`Fifteen`,
    t`Sixteen`,
    t`Seventeen`,
    t`Eighteen`,
    t`Nineteen`,
  ];

  const tens = [
    '',
    '',
    t`Twenty`,
    t`Thirty`,
    t`Forty`,
    t`Fifty`,
    t`Sixty`,
    t`Seventy`,
    t`Eighty`,
    t`Ninety`,
  ];

  const scales = isRupees
    ? ['', t`Thousand`, t`Lakh`, t`Crore`]
    : ['', t`Thousand`, t`Million`, t`Billion`];

  function convertThreeDigitNumber(num: number) {
    let result = '';

    const hundredDigit = Math.floor(num / 100);
    const remainder = num % 100;

    if (hundredDigit > 0) {
      result += ones[hundredDigit] + ` ${t`Hundred`}`;
    }

    if (remainder > 0) {
      if (hundredDigit > 0) {
        result += ` ${t`And`} `;
      }

      if (remainder < 10) {
        result += ones[remainder];
      } else if (remainder < 20) {
        result += teens[remainder - 10];
      } else {
        const tensDigit = Math.floor(remainder / 10);
        const onesDigit = remainder % 10;
        result += tens[tensDigit];
        if (onesDigit > 0) {
          result += ' ' + ones[onesDigit];
        }
      }
    }

    return result;
  }

  function convertInteger(digits: string): string {
    const size = isRupees ? 2 : 3;
    const groups = [digits.slice(-3)];
    let rest = digits.slice(0, -3);
    while (rest && groups.length < scales.length - 1) {
      groups.push(rest.slice(-size));
      rest = rest.slice(0, -size);
    }

    const parts = groups.map((group, index) => {
      const value = parseInt(group);
      return value ? `${convertThreeDigitNumber(value)} ${scales[index]}` : '';
    });
    if (rest && parseInt(rest)) {
      parts.push(`${convertInteger(rest)} ${scales[scales.length - 1]}`);
    }

    return parts
      .reverse()
      .map((part) => part.trim())
      .filter(Boolean)
      .join(' ');
  }

  const spelledOutInteger = convertInteger(integerPart) || t`Zero`;

  let spelledOutDecimal = '';
  const decimalCents = parseInt(decimalPart);

  if (decimalCents !== 0 && isRupees) {
    spelledOutDecimal =
      ` ${t`and`} ` + convertThreeDigitNumber(decimalCents) + ` ${t`Paisa`}`;
  } else if (decimalCents !== 0) {
    spelledOutDecimal = ` ${t`and`} ${decimalPart}/100`;
  }

  const unit = isRupees ? t`Rupees` : currency;
  return `${unit} ${spelledOutInteger}${spelledOutDecimal} ${t`only`}`;
}
