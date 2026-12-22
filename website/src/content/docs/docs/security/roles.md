---
title: Roles and permissions
description: Decide who can see and change what.
sidebar:
  order: 2
---

Open **Setup > Settings** and choose the **Users** tab. It lists the users who can sign in to this company.

## Turning on sign-in

A company with no users can be opened by anyone with the file. Add an **Admin** to require sign-in. Choose a username and password for the first admin.

## Roles

Each user has a **role**:

| Role | Typical use |
|---|---|
| **Admin** | The owner. Manages users, settings and print templates, and restores backups. |
| **Accountant** | Full accounting work. |
| **Data Entry** | Enters vouchers, with limited access to the rest. |
| **Viewer** | Can look at books and reports but not change them. |

You can add users, edit them, make them inactive (they can no longer sign in), and **reset a password**.

## Custom roles

In **Settings > Users**, choose **Add role**. Give it a **Role name**, then choose:

- **May create and edit:** any of Sales Invoice, Purchase Invoice, Payment, Journal Entry, Sales Quote, Sales Order, Purchase Order, Shipment, Purchase Receipt, Stock Movement, Party and Item.
- **May submit and cancel them.**
- **May see reports.**

A role with nothing ticked is view-only. Custom roles never change settings or users. Then pick the role when you add or edit a user.

Changes to a role or a user apply at once, also on [office computers](/docs/security/lan-multi-user/) that are signed in. Resetting a password signs that person out everywhere.

## Good habits

- Give each person their own login, never a shared one. The [audit log](/docs/security/audit-log/) records who did what.
- Keep admin logins to one or two people.
- Make a user inactive instead of deleting them when they leave.
