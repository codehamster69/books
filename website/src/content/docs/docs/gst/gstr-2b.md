---
title: GSTR-2B matching
description: Import your GSTR-2B and see what matches your purchase books.
sidebar:
  order: 5
---

GSTR-2B shows the input tax credit the portal has for you, based on what your suppliers filed. Matching it with your purchase books tells you which suppliers to chase and which credit to claim.

## Steps

1. On the GST portal, download your **GSTR-2B JSON** for the month.
2. In Ledra open **GST > GSTR-2B Reconciliation**.
3. Choose **Choose GSTR-2B JSON** and select the file. Ledra shows the period and GSTIN in it.
4. Set the **From date**, **To date** and the **tolerance in rupees** (small rounding differences that still count as a match).
5. Choose **Reconcile**.

## Reading the result

Each line gets a status:

| Status | Meaning |
|---|---|
| Matched | The supplier's bill in GSTR-2B and your books agree |
| Probable | Looks like the same bill but something differs slightly |
| Mismatch | Same bill, different amounts |
| Missing in books | In GSTR-2B but you have not entered it |
| Missing in GSTR-2B | In your books but the supplier has not reported it |

Lines where the portal says credit is not available show the reason. Use **Export CSV** to share the list with a supplier or your accountant.
