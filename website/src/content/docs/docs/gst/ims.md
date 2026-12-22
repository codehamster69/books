---
title: Invoice Management System (IMS)
description: Accept, reject or keep pending your suppliers' documents and upload the answer to the GST portal.
sidebar:
  order: 6
---

The Invoice Management System (IMS) on the GST portal lists the invoices and notes your suppliers have reported for you. Ledra compares that list with your purchase entries and writes the file the portal takes back.

## Steps

1. On the GST portal open **Services > Returns > Invoice Management System** and download the JSON for the offline tool.
2. In Ledra open **GST > Invoice Management (IMS)** and choose the file.
3. Look at each record. **Accept all that match** accepts those that agree with your books and have no action yet. Nothing else changes until you choose it.
4. Choose **Export JSON for portal** and upload that file on the same portal page. It holds only the records you changed.

Your choices stay while Ledra is open. Choosing another file clears them.

## Things to know

- A record with no action counts as accepted when GSTR-2B is made.
- Rejecting a credit note raises your supplier's tax liability. Ledra never suggests rejecting.
- If GSTR-2B for the month was already made, press **Compute GSTR-2B** on the portal after uploading.
- The portal marks which records cannot be kept pending. A credit note that can be kept pending can stay so for one tax period (a month, or a quarter if you file quarterly). After that, no action counts as accepted.
- When you accept a credit note or an amendment, the portal may ask whether input tax credit is to be reduced. **Yes** without amounts reduces the full tax of the document. Enter amounts to reduce only part. Remarks are needed for **No** and when you enter amounts.
- A supplier's debit note is compared with your purchase bills.
- Import of goods records are not handled here. Act on them on the portal.
