import { t } from 'fyo';

/**
 * One plain sentence per list and report, shown under the page title, for
 * people who have not used accounting software before. Pages that are not
 * listed simply show their title.
 */
export function getListExplanation(schemaName: string): string {
  const sentences: Record<string, string> = {
    SalesInvoice: t`Bills you have given to your customers`,
    PurchaseInvoice: t`Bills you have received from your suppliers`,
    SalesQuote: t`Prices you have offered to customers`,
    SalesOrder: t`Orders customers have placed with you`,
    PurchaseOrder: t`Orders you have placed with suppliers`,
    Payment: t`Money you have received and paid`,
    Party: t`People and businesses you buy from or sell to`,
    Item: t`Things you buy and sell, with their prices and tax`,
    JournalEntry: t`Entries you make by hand, such as depreciation or corrections`,
    StockMovement: t`Goods moved in, out or between your storage places`,
    Shipment: t`Goods you have sent to customers`,
    PurchaseReceipt: t`Goods you have received from suppliers`,
    LandedCost: t`Freight, duty and other costs added to the price of goods you received`,
    BillOfEntry: t`Duty and GST you paid at customs on goods from abroad`,
    ItcReversal: t`GST credit you gave back to the government, or took again`,
    Tax: t`GST and other tax rates you can put on a bill`,
    PriceList: t`Different prices for different customers`,
    SalesPerson: t`People who sell for you, and their commission`,
    FixedAsset: t`Things the business keeps and uses, such as machines and vehicles`,
    TaxBlockOpening: t`What your assets were worth for income tax when you started here`,
    RecurringVoucher: t`Entries Ledra makes for you again and again, such as rent`,
    Employee: t`People who work for you, with their salary`,
    PayRun: t`The salaries of each month, worked out for you`,
    SalaryComponent: t`Parts of a salary, such as basic pay and allowances`,
    SalaryPayment: t`Salaries you have paid out`,
    PayrollDues: t`PF, ESI and tax you have paid for your staff`,
    EmployeeAdvance: t`Money you gave staff early, taken back from their salary`,
    TaxDeclaration: t`What each employee told you for their income tax`,
  };

  return sentences[schemaName] ?? '';
}

export function getReportExplanation(reportClassName: string): string {
  const sentences: Record<string, string> = {
    GeneralLedger: t`Every entry in your books, one line at a time`,
    DayBook: t`Everything that was entered, day by day`,
    ProfitAndLoss: t`What you earned, minus what you spent`,
    BalanceSheet: t`What your business owns and what it owes`,
    ScheduleBalanceSheet: t`The Balance Sheet in the format companies must file`,
    ScheduleProfitAndLoss: t`Profit and Loss in the format companies must file`,
    TrialBalance: t`The total of every account, to check that both sides match`,
    CashFlow: t`Where your cash came from and where it went`,
    FundsFlow: t`How money moved between long-term and daily use`,
    RatioAnalysis: t`Quick checks on the health of your business`,
    OutstandingReceivables: t`Who owes you money, and for how long`,
    OutstandingPayables: t`Who you owe money to, and for how long`,
    OverdueBills: t`Bills past their due date, with interest`,
    PostDatedCheques: t`Cheques dated for a later day`,
    PartyStatement: t`All dealings with one customer or supplier`,
    SalesRegister: t`Every sale, with its tax`,
    PurchaseRegister: t`Every purchase, with its tax`,
    PendingSalesOrders: t`Orders you still have to deliver`,
    PendingPurchaseOrders: t`Orders you are still waiting for`,
    StockLedger: t`Every time stock came in or went out`,
    StockBalance: t`How much stock you have right now`,
    StockSummary: t`Stock at the start, what came in, what went out, and what is left`,
    BatchExpiry: t`Stock that will expire soon`,
    StockAgeing: t`How long your stock has been lying unsold`,
    ReorderStatus: t`Items that are running low and need buying`,
    ItemProfit: t`How much you earned on each item`,
    DepreciationSchedule: t`How the value of your assets goes down each year`,
    IncomeTaxDepreciation: t`Depreciation worked out the income tax way`,
    MsmeDues: t`Small suppliers you must pay on time by law`,
    SalesmanCommission: t`How much commission each salesman has earned`,
    UnpaidCredit: t`Bills not paid in 180 days: the GST credit on them has to go back`,
    GSTR1: t`Your sales, as the GST portal asks for them`,
    GSTR2: t`Your purchases and the GST you paid on them`,
    GSTR3B: t`Your monthly GST summary: tax collected, tax paid, tax due`,
    GSTR9: t`Your GST summary for the whole year`,
    CMP08: t`Quarterly GST statement for composition dealers`,
    GSTR4: t`Yearly GST return for composition dealers`,
    GstCheck: t`Problems to fix before you file GST`,
    TdsDeductions: t`Tax you held back from payments to suppliers`,
    SalaryRegister: t`What each person earned, what was cut and what they got`,
    EmployerCost: t`What your staff cost you, with your share of PF and ESI`,
    SalaryTaxStatement: t`What each person earned this year and the tax you held back`,
    LeaveBalance: t`Paid leave each person has earned, taken and has left`,
    StatutoryBonus: t`The yearly bonus the law asks you to pay`,
    GratuityLiability: t`What you would owe people who have worked for you for years`,
    TcsCollections: t`Tax you collected from customers on top of the bill`,
  };

  return sentences[reportClassName] ?? '';
}
