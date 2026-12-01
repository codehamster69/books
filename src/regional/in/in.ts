import { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { getGstRates } from 'regional/in/gst-rules';

export type TaxType = 'GST' | 'IGST' | 'Exempt-GST' | 'Exempt-IGST';

export async function createIndianRecords(fyo: Fyo) {
  await createTaxes(fyo);
}

async function createTaxes(fyo: Fyo) {
  const today = DateTime.local().toISODate();
  const rates = new Set(
    getGstRates()
      .filter(
        ({ effectiveFrom, effectiveTo }) =>
          effectiveFrom <= today &&
          (effectiveTo === null || effectiveTo >= '2017-07-01')
      )
      .map(({ rate }) => rate)
  );
  const GSTs = {
    GST: rates,
    IGST: rates,
    'Exempt-GST': [0],
    'Exempt-IGST': [0],
  };

  for (const type of Object.keys(GSTs)) {
    for (const percent of GSTs[type as TaxType]) {
      const name = `${type}-${percent}`;
      const details = getTaxDetails(type as TaxType, percent);

      const newTax = fyo.doc.getNewDoc('Tax', { name, details });
      await newTax.sync();
    }
  }
}

function getTaxDetails(type: TaxType, percent: number) {
  if (type === 'GST') {
    return [
      {
        account: 'CGST',
        rate: percent / 2,
      },
      {
        account: 'SGST',
        rate: percent / 2,
      },
    ];
  }

  return [
    {
      account: type.toString().split('-')[0],
      rate: percent,
    },
  ];
}
