---
title: TCS and Form 143
description: Collect TCS on sales, pay it with challans and make the Form 143 file.
sidebar:
  order: 3
---

**TCS** (tax collected at source) applies to the sale of certain goods. Ledra adds it on the sales invoice, tracks it, and prepares the return. These steps apply once you have the TCS features in your version.

## Set up

- In the accounting settings, set the **TCS Payable Account** (the default is "TCS Payable").
- On each item that attracts TCS, set **TCS Goods**.

## Collecting TCS

On a sales invoice, items marked with TCS Goods get TCS worked out under section 394(1), shown as **Value for TCS**, **TCS Rate (%)** and **TCS Collected**. The amount is added to the bill so the buyer pays it with the invoice, and it is credited to the TCS payable account.

## Reports and challans

The **TDS / TCS** group in the sidebar has:

- **TCS Collections**: what you have collected and not yet deposited.
- **TCS Challans**: record each deposit. Choose the collections it pays, then enter the **Deposit Date**, **BSR Code**, **Challan Serial No.** and **CIN / CRN**, plus any interest and late fee.

## Form 143

Open **TDS / TCS > TCS Return (Form 143)**. It works like [Form 140](/docs/tds/challans-and-form-140/): choose the tax year and quarter, fix anything the check lists, and save the file. Validate it with the official utility and upload it yourself.

:::note
Ledra generates files for upload through the official utility. It does not file for you and is not a certified filing service.
:::
