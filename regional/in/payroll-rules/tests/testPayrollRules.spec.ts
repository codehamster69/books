import test from 'tape';
import {
  computeEsi,
  computeIncomeTax,
  computeLwf,
  computePf,
  computeProfessionalTax,
  getEmployedDays,
  getEsiPeriodStart,
  getGratuity,
  getGratuityYears,
  getLwfShortfall,
  getMonthlyTds,
  getPfCharges,
  getStatutoryBonus,
  getStatutoryWages,
  getTaxableIncome,
  isOverTaxFreeLimit,
  PfInput,
  toRupee,
} from '..';

const pfInput = (over: Partial<PfInput>): PfInput => ({
  month: '2026-12',
  fullWages: 20000,
  earnedWages: 20000,
  member: 'Automatic',
  wasMember: true,
  pensionMember: 'Automatic',
  wasPensionMember: true,
  ...over,
});

test('statutory wages add back allowances over half', (t) => {
  const lines = (wages: number, allowance: number, other = 0) => [
    { kind: 'Wages' as const, amount: wages },
    { kind: 'Allowance' as const, amount: allowance },
    { kind: 'Not Wages' as const, amount: other },
  ];
  t.equal(getStatutoryWages(lines(12000, 8000)), 12000);
  t.equal(getStatutoryWages(lines(8000, 12000)), 10000);
  t.equal(getStatutoryWages(lines(8000, 12000, 5000)), 10000);
  t.equal(
    getStatutoryWages([{ kind: 'Not ESI', amount: 900 }, ...lines(8000, 0)]),
    8900
  );
  const pf = (wages: number) => 0.12 * Math.min(wages, 25000);
  t.equal(getStatutoryWages(lines(15000, 5000), pf), 15000);
  // wages = (20,000 + 12% of wages) / 2
  t.equal(getStatutoryWages(lines(8000, 12000), pf), 10638);
  // PF stops at 3,000: (1,50,000 + 3,000) / 2
  t.equal(getStatutoryWages(lines(60000, 90000), pf), 76500);
  t.end();
});

test('rupee rounding', (t) => {
  t.equal(toRupee(10.5), 11);
  t.equal(toRupee(10.49), 10);
  t.equal(toRupee(1.1 * 5), 6);
  t.end();
});

test('PF follows the EPFO examples', (t) => {
  for (const [wages, ee, pension, employer] of [
    [10000, 1200, 833, 367],
    [15000, 1800, 1250, 550],
    [20000, 2400, 1666, 734],
    [25000, 3000, 2083, 917],
    [40000, 3000, 2083, 917],
  ]) {
    const pf = computePf(pfInput({ fullWages: wages, earnedWages: wages }));
    t.deepEqual(
      [pf.employee, pf.pension, pf.employer],
      [ee, pension, employer],
      `${wages}`
    );
  }
  const noPension = computePf(
    pfInput({ fullWages: 35000, earnedWages: 35000, wasPensionMember: false })
  );
  t.deepEqual([noPension.pension, noPension.employer], [0, 3000]);
  t.equal(
    computePf(
      pfInput({ fullWages: 35000, earnedWages: 35000, wasMember: false })
    ).epfWages,
    0,
    'a new joiner over the ceiling need not join'
  );
  t.end();
});

test('PF of September 2026 is split at the new ceiling', (t) => {
  const sept = { month: '2026-09' };
  const fresh = computePf(
    pfInput({ ...sept, wasMember: false, wasPensionMember: false })
  );
  t.deepEqual([fresh.epfWages, fresh.epsWages], [9333, 9333]);
  const onFull = computePf(
    pfInput({ ...sept, onFullWages: true, wasPensionMember: false })
  );
  t.deepEqual([onFull.epfWages, onFull.epsWages], [20000, 9333]);
  const capped = computePf(pfInput(sept));
  t.deepEqual([capped.epfWages, capped.epsWages], [17333, 17333]);
  t.end();
});

test('pension stops at 58, and charges have a minimum', (t) => {
  t.equal(computePf(pfInput({ dateOfBirth: '1968-12-01' })).epsWages, 0);
  t.equal(computePf(pfInput({ dateOfBirth: '1968-12-17' })).epsWages, 10323);
  t.equal(computePf(pfInput({ dateOfBirth: '1969-01-01' })).epsWages, 20000);
  t.deepEqual(getPfCharges({ epfWages: 20000, edliWages: 20000 }), {
    edli: 100,
    admin: 500,
  });
  t.deepEqual(getPfCharges({ epfWages: 200000, edliWages: 200000 }), {
    edli: 1000,
    admin: 1000,
  });
  t.end();
});

test('ESI rounds up and stays to the end of the period', (t) => {
  const input = {
    month: '2026-12',
    fullWages: 15001,
    earnedWages: 15001,
    paidDays: 26,
    member: 'Automatic' as const,
    coveredInPeriod: false,
  };
  t.deepEqual(computeEsi(input), {
    wages: 15001,
    employee: 113,
    employer: 488,
  });
  const over = { ...input, fullWages: 22000, earnedWages: 22000 };
  t.equal(computeEsi(over).employer, 0);
  t.equal(computeEsi({ ...over, coveredInPeriod: true }).employer, 715);
  t.equal(computeEsi({ ...over, hasDisability: true }).employer, 715);
  const low = computeEsi({ ...input, fullWages: 4000, earnedWages: 4000 });
  t.deepEqual([low.employee, low.employer], [0, 130]);
  t.equal(getEsiPeriodStart('2027-02'), '2026-10');
  t.equal(getEsiPeriodStart('2026-09'), '2026-04');
  t.end();
});

test('professional tax and labour welfare fund', (t) => {
  const pt = (month: string, state: string, gross: number, gender = 'Male') =>
    computeProfessionalTax({
      month,
      state,
      gender,
      gross,
      halfYearGross: gross * 6,
      yearGross: gross * 12,
    });
  t.equal(pt('2026-12', 'Maharashtra', 30000), 200);
  t.equal(pt('2027-02', 'Maharashtra', 30000), 300);
  t.equal(pt('2026-12', 'Maharashtra', 20000, 'Female'), 0);
  t.equal(pt('2026-12', 'Delhi', 30000), 0);
  t.equal(pt('2026-12', 'Gujarat', 30000), 200);
  t.equal(
    computeLwf({ month: '2026-11', state: 'Maharashtra', wages: 20000 })
      .employee,
    0
  );
  const lwf = computeLwf({
    month: '2026-12',
    state: 'Maharashtra',
    wages: 20000,
  });
  t.ok(lwf.employee > 0 && lwf.employer >= lwf.employee);
  t.end();
});

test('Bihar takes the tax in September, and the rest in February', (t) => {
  const pt = (month: string, yearGross: number, paidInYear = 0) =>
    computeProfessionalTax({
      month,
      state: 'Bihar',
      gross: 50000,
      halfYearGross: 300000,
      yearGross,
      paidInYear,
    });
  t.equal(pt('2026-09', 600000), 2000);
  t.equal(pt('2026-11', 600000), 0);
  t.equal(pt('2027-02', 600000, 2000), 0);
  t.equal(pt('2027-02', 1100000, 2000), 500, 'only what is missing');
  t.equal(pt('2027-02', 600000), 2000, 'joined after September');
  t.end();
});

test('Punjab taxes people over their own income-tax free limit', (t) => {
  const pt = (income: number, regime: 'New' | 'Old', age = 30) =>
    computeProfessionalTax({
      month: '2026-12',
      state: 'Punjab',
      gross: 40000,
      halfYearGross: 240000,
      yearGross: 480000,
      paysIncomeTax: isOverTaxFreeLimit({ taxYear: 2026, regime, income, age }),
    });
  t.equal(pt(400000, 'New'), 0);
  t.equal(pt(400010, 'New'), 200);
  t.equal(pt(250000, 'Old'), 0);
  t.equal(pt(300000, 'Old'), 200);
  t.equal(pt(300000, 'Old', 65), 0, 'senior citizens have a higher limit');
  t.end();
});

test('labour welfare funds with a minimum, in halves and for shops', (t) => {
  const lwf = (month: string, state: string, isShop = false) =>
    computeLwf({ month, state, wages: 20000, isShop });
  t.deepEqual(lwf('2026-06', 'Odisha'), { employee: 10, employer: 20 });
  t.deepEqual(lwf('2026-12', 'Odisha'), { employee: 10, employer: 20 });
  t.deepEqual(lwf('2026-11', 'Kerala'), { employee: 0, employer: 0 });
  t.deepEqual(lwf('2026-11', 'Kerala', true), { employee: 50, employer: 50 });
  t.deepEqual(lwf('2026-12', 'Kerala', true), { employee: 50, employer: 50 });
  t.deepEqual(lwf('2026-11', 'Maharashtra', true), {
    employee: 0,
    employer: 0,
  });
  t.equal(getLwfShortfall('2026-12', 'Madhya Pradesh', 500), 2000);
  t.equal(getLwfShortfall('2026-12', 'Madhya Pradesh', 2550), 0);
  t.equal(getLwfShortfall('2026-12', 'Madhya Pradesh', 0), 0);
  t.equal(getLwfShortfall('2026-11', 'Madhya Pradesh', 500), 0);
  t.equal(getLwfShortfall('2026-12', 'Chhattisgarh', 450), 1050);
  t.end();
});

test('income tax of the year', (t) => {
  const tax = (income: number, regime: 'New' | 'Old' = 'New', age = 30) =>
    computeIncomeTax({ taxYear: 2026, regime, income, age });
  t.equal(tax(1200000), 0);
  t.equal(tax(1210000), 10400, 'marginal relief over 12 lakh');
  t.equal(tax(1600000), 124800);
  t.equal(tax(2400000), 312000);
  t.equal(tax(500000, 'Old'), 0);
  t.equal(tax(1000000, 'Old'), 117000);
  t.equal(tax(1000000, 'Old', 65), 114400);
  t.equal(tax(1000000, 'Old', 82), 104000);
  // 50 lakh: 10,80,000. One lakh more may cost no more than one lakh.
  t.equal(tax(5000000), 1123200);
  t.equal(tax(5010000), 1133600);
  t.end();
});

test('taxable income and monthly TDS', (t) => {
  const salary = {
    taxable: 1200000,
    basic: 600000,
    hra: 300000,
    pf: 36000,
    professionalTax: 2500,
  };
  t.equal(getTaxableIncome(2026, salary, { regime: 'New' }), 1125000);
  t.equal(
    getTaxableIncome(2026, salary, {
      regime: 'Old',
      rentPaid: 240000,
      savings: 200000,
    }),
    // HRA 1,80,000, standard 50,000, professional tax 2,500, savings 1,50,000
    817500
  );
  const month = {
    taxYear: 2026,
    annualTax: 12000,
    deductedSoFar: 9000,
    monthsLeft: 4,
    taxableThisMonth: 100000,
    hasPan: true,
  };
  t.equal(getMonthlyTds(month), 750);
  t.equal(getMonthlyTds({ ...month, hasPan: false }), 20000);
  t.end();
});

test('days, gratuity and bonus', (t) => {
  t.equal(getEmployedDays('2026-12'), 31);
  t.equal(getEmployedDays('2026-12', '2026-12-11', '2026-12-20'), 10);
  t.equal(getEmployedDays('2026-12', '2027-01-01'), 0);
  t.equal(getGratuityYears('2020-01-01', '2026-06-30'), 6);
  t.equal(getGratuityYears('2020-01-01', '2026-07-31'), 7);
  t.equal(getGratuity(26000, 6), 90000);
  const months = Array.from({ length: 12 }, () => ({
    fullWages: 14000,
    earnedWages: 14000,
    paidDays: 30,
  }));
  t.equal(getStatutoryBonus({ months, percent: 8.33 }), 6997);
  t.equal(
    getStatutoryBonus({ months: months.slice(0, 1), percent: 8.33 }),
    583
  );
  t.end();
});
