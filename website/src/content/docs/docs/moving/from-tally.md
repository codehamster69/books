---
title: Moving from Tally
description: Import your ledgers, items and vouchers from Tally's XML export.
sidebar:
  order: 1
---

Ledra imports Tally data from the XML files Tally can export. You can keep working in Tally until you are happy with the result.

## What you need

- Your Tally company, open in Tally.
- A **masters** XML file (ledgers, groups, items) and, optionally, a **vouchers** XML file.
- A new Ledra company with the same financial year start as the Tally books.

## Export from Tally

In Tally, use its export feature to save the masters and then the vouchers as XML. The exact menu names differ between Tally versions, so follow Tally's own help for "Export" with the XML format. Export the masters and the vouchers for the period you want.

## Import into Ledra

Open **Setup > Import from Tally**. The screen walks you through five steps:

1. **Select masters XML.**
2. **Select vouchers XML** (optional, you can import masters first).
3. **Preview.** Ledra shows how many ledgers, items and vouchers it will create, how many are already imported, and how many are skipped.
4. **Import.**
5. **Reconciliation.** Ledra compares balances with Tally's and lists any differences by ledger. You can export the list to CSV.

Running the import again is safe: vouchers that are already imported are recognised and skipped.

## Things to know

- A voucher type that Ledra cannot map exactly is brought in as a **Journal Entry**, and Ledra tells you how many fell back this way so you can review them.
- Always compare the **Trial Balance** in Ledra with the one in Tally for the same dates.
- Credit and debit notes in Ledra are entered through Ctrl+F8 and Ctrl+F9. See [Credit and debit notes](/docs/daily/credit-debit-notes/).

## After the import

1. Check the Trial Balance and a few party statements.
2. Set up GST: [GST setup](/docs/gst/setup/).
3. Try your bill layout in the [Bill Designer](/docs/daily/bill-designer/).
4. Learn the [keyboard shortcuts](/docs/getting-started/keyboard-shortcuts/).
