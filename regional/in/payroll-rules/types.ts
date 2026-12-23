export type SlabRow = {
  /** Inclusive upper limit; null for the last slab */
  upTo: number | null;
  amount: number;
  /** One month that differs so that the year adds up to the legal cap */
  specialMonth?: { month: number; amount: number };
};

export type ProfessionalTaxRule = {
  from: string | null;
  to: string | null;
  appliesTo: 'all' | 'men' | 'women';
  salaryBasis: 'month' | 'halfYear' | 'year';
  deduct: 'monthly' | 'halfYearly' | 'yearly';
  deductMonths?: number[];
  /** Only people whose taxable income is over the income-tax free limit */
  incomeTaxPayersOnly?: boolean;
  slabs: SlabRow[];
};

export type LwfRule = {
  state: string;
  from: string | null;
  months: number[];
  employee?: number;
  employer?: number;
  percent?: {
    employee: number;
    employer: number;
    employeeMax?: number | null;
    employerMax?: number | null;
  } | null;
  slabs?: { upTo: number | null; employee: number; employer: number }[];
  maxWage?: number | null;
  /** The fund applies from this many workers */
  minEmployees?: number;
  /** The least the employer pays for all workers together, each time */
  employerMinimum?: number;
  /** Paid every month by shops, besides this fund */
  shopFund?: { employee: number; employer: number };
};

export type TaxRegime = 'New' | 'Old';
