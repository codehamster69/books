---
title: E-invoice
description: Make the IRN JSON for the IRP, then import the response so the IRN and QR print on your bill.
sidebar:
  order: 7
---

If your turnover requires e-invoicing, each B2B invoice must get an **IRN** (Invoice Reference Number) from the government's Invoice Registration Portal (IRP).

Ledra works with the portal's **bulk upload** route. It does not call the IRP for you.

## Steps

1. Open **GST > E-invoice & E-way Bill**.
2. Choose the **E-invoice** tab, pick the dates, and choose **Load**. Ledra lists your invoices.
3. Choose **Export e-invoice JSON** and save the file.
4. Upload the file on the IRP (bulk generation). The IRP gives you a response file back (JSON or CSV).
5. In Ledra, choose **Import portal response** and pick that file. Ledra attaches the **IRN, acknowledgement number and QR code** to each invoice, and tells you how many invoices it attached.
6. Print the invoice. The IRN and QR now appear on the bill. See [Bill designer and printing](/docs/daily/bill-designer/).

## Before you export

Run [GST Check](/docs/gst/gst-check/). It reports e-invoice data problems (for example a missing address) so the IRP does not reject the file.

## Good to know

- The invoice cannot be changed after it has an IRN. Make a credit note if something is wrong.
- Keep the IRP response files safe; they are your proof of registration.
