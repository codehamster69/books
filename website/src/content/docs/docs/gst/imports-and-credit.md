---
title: Imports and GST credit you can't claim
description: Enter bills of entry, add duty and freight to the cost of goods, and give back GST credit when the law asks for it.
sidebar:
  order: 7
---

## Goods from abroad

1. Set the supplier's GST type to **Overseas**.
2. Enter the supplier's bill as a purchase invoice. Goods on it carry no GST, because customs collects it. Services from abroad keep IGST, under reverse charge.
3. Open **Purchases > Bills of Entry (Imports)** and enter the 7-digit number, the port code, and the value and duty of each line as printed on the bill of entry. Ledra works out the duty, the 10% social welfare surcharge and the IGST from the rates. Type over any amount that differs, for example when the goods are exempt from the surcharge.
4. Submit it. The IGST becomes your GST credit, and the duty is booked to **Customs Duty**.

The IGST shows in GSTR-3B under 4(A)(1) and in GSTR-9 under 6E. GSTR-2B Reconciliation checks it against what customs reported. GST Check reminds you of bills for goods from abroad that have no bill of entry.

## Add duty and freight to the cost of goods

Open **Inventory > Landed Cost**, or press **Create > Landed Cost** on a submitted bill of entry. Choose the purchase receipts and list the costs, with the account where each one is booked now. Ledra shares the costs out by value or by quantity and moves them from those accounts into stock. The share of goods that have already left stock goes to cost of goods sold.

A landed cost can be cancelled until more of those goods leave stock.

## GST that can't be claimed

Some GST can never be claimed, such as on food, most cars and gifts (section 17(5) of the CGST Act). Tick **GST credit not allowed** on that line of the purchase invoice. The GST is then added to the cost of the line. Composition dealers can't claim any, so Ledra ticks it for them.

GSTR-3B shows this GST under 4(A) and takes it away again under 4(B)(1), as the portal expects.

## Bills unpaid for 180 days

If you have not paid a supplier within 180 days of the bill date, the GST credit has to be given back for the unpaid part (rule 37). It can be claimed again once you pay.

Open **GST > Bills Unpaid for 180 Days** and choose **Make Entries > For all these bills**. Ledra makes a draft for each bill. Check each one and submit it. Interest is not worked out: ask your accountant.

For other reasons, such as rule 42 or a supplier who did not file, make an entry under **GST > GST Credit Given Back**.
