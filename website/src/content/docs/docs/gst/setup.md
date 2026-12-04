---
title: GST setup
description: What to set up before you generate GST returns.
sidebar:
  order: 1
---

Good GST returns start with good setup. Spend ten minutes here once.

## Your company

- Enter your company's **GSTIN** in **Setup > Settings**. Ledra checks the 15-character format and its check digit, and tells you if it has a typing mistake.
- Set your **address** (state, PIN and so on) in **Print Settings**. It is needed on bills and for e-invoice.

## Tax templates

**Setup > Tax Templates** holds your GST rates (such as GST 5%, 12%, 18%, 28%). Ledra splits tax into CGST and SGST for sales within your state, and IGST for sales to other states.

## Parties

For each customer and supplier, enter their **GSTIN** if registered, and their state. Unregistered customers can be left without a GSTIN.

## Items

Give every item an **HSN or SAC code** and a GST rate. Missing or invalid HSN codes are listed by [GST Check](/docs/gst/gst-check/).

## Check before you file

Run **GST > GST Check** for the month. It finds problems before the portal does. Then use [GSTR-1](/docs/gst/gstr-1/) and [GSTR-3B](/docs/gst/gstr-3b/).

:::note
Ledra prepares files that you upload yourself on the GST portal or its offline tool. It does not file returns for you.
:::
