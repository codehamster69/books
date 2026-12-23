---
title: GSTR-9C
description: The reconciliation between your yearly accounts and your annual return, needed above ₹5 crore turnover.
sidebar:
  order: 10
---

GSTR-9C compares your yearly accounts with your annual return, GSTR-9. You have to file it if your aggregate turnover (every GSTIN under your PAN) is above ₹5 crore. You certify it yourself.

1. Finish GSTR-9 for the year, and get your accounts audited.
2. Open **GST > GSTR-9C Reconciliation** and choose the financial year.
3. Untick income that is not turnover, such as interest on deposits.
4. Go through the tables in order. A grey figure in an empty box is what Ledra worked out; type over it only if your own figure is different.
5. Where the two sides differ, write the reason under the table.
6. Press **Save**, then **Export JSON**, and upload the file on the GST portal.

**Compare every figure with your audited accounts.** Ledra only knows what is in your books. In particular:

- 12A and Table 14 come from your purchase bills. Credit changed by journal entry, and expenses entered without a bill, are not there.
- Ledra does not record sales on which the buyer or an e-commerce operator pays the tax (7D, 7D1). Type them if you have any.
- Amendments of one year's sales made in the next year's returns are not tracked. Check 5Q, 7F and 9Q against the GSTR-9 you filed.
- The portal's offline tool (version 2.9) has no key for Table 17 (late fee), so it is saved in Ledra but is not in the JSON file.
- Table 9 of GSTR-9 also holds interest, late fee and penalty, and 9Q has to include them. Ledra has no record of these, so type them in the row above 9Q, together with any extra tax from Tables 10 and 11 of GSTR-9.
- Tax at a rate with no row of its own is counted in 9P, but the portal's tool leaves the row out of the file.
