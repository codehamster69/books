---
title: Moving from Busy
description: Import directly from Busy's company data folder or a Busy backup file.
sidebar:
  order: 2
---

Ledra can read Busy's data directly, so you do not have to export anything from Busy first.

## What you need

- Busy's **company data files**: the `db1YYYY.bds` files from the company folder inside Busy's DATA folder (one file per financial year), **or** a Busy backup `.zip`.
- A new Ledra company with the same financial year start as the Busy books.

:::caution
Take a fresh Busy backup or copy the data folder first, and import from the copy. Ledra only reads the files, but a copy is a good habit.
:::

## Import

1. Open **Setup > Import from Busy**.
2. **Select Busy company data.** Choose the `db1YYYY.bds` files, or the backup zip.
3. Review the preview of what will come across.
4. Import. Ledra then compares each ledger's closing balance with Busy's on the closing date and lists differences.

## After the import

- Compare the **Trial Balance** in Ledra with Busy's for the same dates.
- Check a few parties' statements and your stock quantities.
- Set up GST: [GST setup](/docs/gst/setup/).

If something does not match, [contact support](/support) and tell us your Busy version. Busy stores data differently between versions.
