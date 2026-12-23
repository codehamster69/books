---
title: GSTR-9, CMP-08 and GSTR-4
description: Annual return for regular taxpayers, and the quarterly statement and annual return for composition dealers.
sidebar:
  order: 6
---

## GSTR-9 (annual return)

GSTR-9 sums up a whole financial year. Ledra works the figures out from your books.

1. Make sure all months' vouchers are entered and each month's GSTR-1 and GSTR-3B are done.
2. Open **GST > GSTR-9 Annual** and choose the financial year.
3. Review the figures, and export the JSON if you want to load it into the portal's tool.
4. **Compare with the portal.** Ledra's file has not been checked against a file from the GST portal's offline tool, so compare its figures with the portal's auto-filled GSTR-9 before filing.

Ledra works out outward supplies (Tables 4 and 5, with exports, SEZ supplies, deemed exports and reverse charge), input tax credit (Table 6, with imports of goods and services), credit given back or not allowed (Table 7), tax payable (Table 9) and the HSN summaries (Tables 17 and 18). It does **not** work out advances, ISD, amendments, the differences in Table 8, or the cash/ITC paid columns of Table 9. Add those on the portal.

## CMP-08 (composition dealers)

If you are registered under the composition scheme, set **Composition Scheme** in the accounting settings (Manufacturer 1%, Trader 1%, Restaurant 5% or Services 6%). A **CMP-08** report then appears under **GST** (it is hidden for regular taxpayers).

Ledra works out the quarter's turnover and the tax at the flat rate, half CGST and half SGST/UTGST. CMP-08 is filed online on the GST portal, so Ledra gives you the figures to type in. Traders pay only on taxable goods. If some sales have no GST rate on the bill, choose under **Sales with No GST Rate** whether they are taxable or exempt. Until you choose, they count as taxable, and GSTR-4 cannot be exported. If you sell both kinds, set the exempt tax on the exempt items before you bill them.

Purchases marked as reverse charge are shown separately, with the tax you owe on them.

## GSTR-4 (composition annual return)

Once a year a composition dealer also files GSTR-4. Open **GST > GSTR-4 Annual**, choose the financial year, check the figures and export the JSON. The file follows the GST portal's GSTR-4 offline tool (version 4.2); upload it on the portal and compare before you file.

- **4A to 4D** list your purchases: from registered suppliers (with and without reverse charge), from unregistered suppliers, and services bought from abroad. Returns are taken off, so a figure can be below zero.
- **5** adds up your four CMP-08 quarters. The portal fills this itself, so it is not in the file.
- **6** shows your sales by tax rate, and your reverse charge purchases by rate. The portal works out the purchase rows from 4B to 4D.

Before you export:

- Save each unregistered supplier's PAN if you have it. The portal cannot take reverse charge purchases both within your state and from another state under one PAN (or under no PAN), and Ledra will not write the file until this is fixed.
- Purchases of goods outside GST (such as petrol) and goods imported from abroad are left out.
- The place of supply in Table 4 is always your own state, as the offline tool requires.
- Table 7 (TDS and TCS credit), cess, interest and late fee are not worked out; the portal fills or asks for these.
