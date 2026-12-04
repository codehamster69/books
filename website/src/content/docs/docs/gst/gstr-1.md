---
title: GSTR-1
description: Review your sales for the month and generate the GSTR-1 upload file.
sidebar:
  order: 3
---

GSTR-1 is your return of outward supplies (sales).

## Steps

1. Run [GST Check](/docs/gst/gst-check/) and fix the errors.
2. Open **GST > GSTR1** and choose the period.
3. Review the report. Sales are grouped the way the return needs them: to registered buyers, large and small unregistered sales, credit and debit notes, nil-rated and exempt supplies, and HSN summary.
4. Export the file in the GST offline tool's JSON layout.
5. Upload it on the GST portal (or load it in the offline tool), check the summary there, and file.

## What is in the file

Lines with a positive GST rate go to the tax tables. Zero-rated, exempt and non-GST lines go to the nil-rated table. Credit notes to registered buyers go to the credit-note table. The HSN summary is split between business and consumer sales, and your document counts per number series are included.

:::caution
Export invoices (zero-rated exports) are not produced in the file yet. If you export goods, add those details on the portal.
:::

You can also export the GSTR-1 report to Excel from the report screen, to share with your accountant.
