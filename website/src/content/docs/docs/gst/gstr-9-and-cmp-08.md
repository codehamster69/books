---
title: GSTR-9 and CMP-08
description: Annual return for regular taxpayers and the quarterly statement for composition dealers.
sidebar:
  order: 6
---

## GSTR-9 (annual return)

GSTR-9 sums up a whole financial year. Ledra works the figures out from your books.

1. Make sure all months' vouchers are entered and each month's GSTR-1 and GSTR-3B are done.
2. Open **GST > GSTR-9 Annual** and choose the financial year.
3. Review the figures, and export the JSON if you want to load it into the portal's tool.
4. **Compare with the portal.** Ledra's file has not been checked against a file from the GST portal's offline tool, so compare its figures with the portal's auto-filled GSTR-9 before filing.

Ledra works out outward supplies (Tables 4 and 5), input tax credit on domestic purchases (Table 6B), tax payable (Table 9) and the HSN summaries (Tables 17 and 18). It does **not** work out exports and SEZ supplies, deemed exports, advances, reverse charge, imports, ISD, reversals (Table 7), amendments, or the cash/ITC paid columns of Table 9. Add those on the portal.

## CMP-08 (composition dealers)

If you are registered under the composition scheme, set **Composition Scheme** in the accounting settings (Manufacturer 1%, Trader 1%, Restaurant 5% or Services 6%). A **CMP-08** report then appears under **GST** (it is hidden for regular taxpayers).

Ledra works out the quarter's turnover and the tax at the flat rate, half CGST and half SGST/UTGST. CMP-08 is filed online on the GST portal, so Ledra gives you the figures to type in. Inward supplies under reverse charge are not tracked and show as zero.
