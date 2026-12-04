---
title: GST Check
description: Find return errors inside Ledra and fix them before you generate the upload file.
sidebar:
  order: 2
---

**GST > GST Check** looks through a period's vouchers for problems that would make a return wrong or make the portal reject your upload. It runs on your computer and never contacts the portal.

## How to use it

1. Open **GST > GST Check** and choose the period.
2. Read the list. Each problem is marked **Error** (the return or upload will be wrong) or **Warning** (worth a look).
3. Click a problem to open the voucher or party that needs fixing, correct it, and come back.
4. When the list is clean, generate your file.

## What it looks for

- Your company GSTIN missing or invalid.
- A customer's or supplier's GSTIN that is not valid: wrong length, a state code that does not exist, or a failed check digit (usually a typing mistake).
- HSN or SAC codes that are missing or cannot be filed.
- E-invoice data problems, such as a missing address, shown as "E-invoice: ..." with what to fix.
- Other mismatches in the period's data that would affect GSTR-1 or GSTR-3B.

The list of checks grows with each update, so keep Ledra up to date.

:::tip
Run GST Check at the start of the month and again just before you generate the return. Fixing errors as you go is easier than fixing 200 at once.
:::
