---
title: Export to Tally for your CA
description: Make Tally XML files from your Ledra books so your accountant can open them in Tally.
sidebar:
  order: 3
---

Many CAs still work in Tally. Ledra can make Tally XML files from your books so you do not have to re-enter anything.

<img src="/screenshots/export-to-tally.webp" alt="Export to Tally screen with From and To dates, a Prepare Files button, two save buttons and numbered steps for TallyPrime." width="1440" height="900" loading="lazy" decoding="async" />

## What is exported

Ledger accounts with opening balances, customers and suppliers with GSTIN and bill-wise details, and every voucher in the period you choose. Invoices go across as **accounting vouchers**: amounts, taxes and parties, but without stock items.

## Steps

1. In Ledra open **Setup > Export to Tally**.
2. Choose the **From** and **To** dates. Use the same dates as the Tally company.
3. Choose **Prepare Files**. Ledra shows how many ledgers, groups and vouchers it found.
4. Choose **1. Save Masters File**, then **2. Save Transactions File**.
5. Send both files to your CA. They follow the steps on the screen:
   1. In TallyPrime, open a company whose books begin on the same date as your export.
   2. Import > Masters, and pick the masters file. If Tally asks what to do with masters that already exist (such as Cash), choose to modify them with the new data.
   3. Import > Transactions, and pick the transactions file.
   4. Check the Trial Balance in Tally against Ledra's for the same dates.

## Good to know

- Each customer and supplier carries its unpaid bills at the start date, so Tally's bill-wise outstanding matches Ledra's.
- CGST, SGST and IGST ledgers are marked as GST duty ledgers (Central, State and Integrated Tax), so Tally's GST reports pick them up.
- The files carry GST details and the address both in the layout of TallyPrime 3.0 and later (with an "applicable from" date) and in the older layout, so each Tally version reads its own.
- Stock is not exported. If the Tally company keeps stock with **accounts integrated with inventory**, Tally works out the stock ledger's balance from stock items, so the stock value from Ledra will not show there. Your CA can turn integration off in F11 Features, or enter the closing stock in Tally.
