---
title: E-invoice
description: Get IRNs by uploading Ledra's JSON on the IRP, or live with your own GSP or e-invoice API access.
sidebar:
  order: 7
---

If your turnover requires e-invoicing, each B2B invoice must get an **IRN** (Invoice Reference Number) from the government's Invoice Registration Portal (IRP).

Ledra gives you two ways:

- **File upload (default, free):** export a JSON file, upload it on the IRP, import the response.
- **Live, with your own API access (optional):** Ledra sends each invoice to the IRP and attaches the IRN in one click. You sign up with a GSP (or have direct API access) and enter its details; Ledra itself charges nothing extra for this.

## Steps (file upload)

1. Open **GST > E-invoice & E-way Bill**.
2. Choose the **E-invoice** tab, pick the dates, and choose **Load**. Ledra lists your invoices.
3. Choose **Export e-invoice JSON** and save the file.
4. Upload the file on the IRP (bulk generation). The IRP gives you a response file back (JSON or CSV).
5. In Ledra, choose **Import portal response** and pick that file. Ledra attaches the **IRN, acknowledgement number and QR code** to each invoice, and tells you how many invoices it attached.
6. Print the invoice. The IRN and QR now appear on the bill. See [Bill designer and printing](/docs/daily/bill-designer/).

## Live IRNs with your own GSP

1. Get API access:
   - **Adaequare GSP:** sign up with Adaequare for e-invoice API access. They give you a **GSP app ID and secret** (they charge you per invoice, not Ledra).
   - **Direct IRP API:** if the portal has given your business direct API access, note your **client ID, client secret** and download the **public key** (.pem).
2. On the e-invoice portal, go to **API Registration > Create API User**. Choose **Through GSP** (and pick your GSP) or **Through ERP** for direct access. Note the API username and password.
3. In Ledra, open **Settings > E-invoice API**. Pick how you connect, enter the details and choose **Save and Test Login**. Tick **Sandbox** first if your GSP gave you test keys.
4. On **GST > E-invoice & E-way Bill**, load your invoices and choose **Generate IRN online**. The IRN and QR are attached at once; the list shows each IRN.
5. For goods, fill in the transport details and choose **Generate e-way bill online (by IRN)**. Bills without an IRN (unregistered buyers) still use the e-way bill JSON file.
6. To cancel an IRN (allowed within 24 hours), choose **Cancel IRN** next to the invoice, pick a reason, and cancel the invoice in Ledra too.

Passwords and secrets are stored encrypted on that computer only. If an invoice was already registered (for example from another computer), Ledra fetches its existing IRN instead of failing.

## Before you export

Run [GST Check](/docs/gst/gst-check/). It reports e-invoice data problems (for example a missing address) so the IRP does not reject the file.

## Good to know

- The invoice cannot be changed after it has an IRN. Make a credit note if something is wrong.
- Keep the IRP response files safe; they are your proof of registration.
- Remove the API details in **Settings > E-invoice API** at any time to go back to file upload.
