---
title: Audit log
description: A tamper-evident record of every change to your books.
sidebar:
  order: 3
---

Ledra keeps an **audit log** of changes: when records were added, changed, deleted, renamed, submitted or cancelled, and by whom.

## Why "tamper-evident"

Each entry in the log is linked to the one before it by a checksum. If anyone edits or removes an old entry, the chain no longer matches, and Ledra can tell. It cannot stop someone with access to the file from trying, but it makes silent changes visible.

## What it is for

- Answering "who changed this invoice?"
- Showing your CA or an auditor that the books were not altered after the fact.
- Spotting mistakes, such as a voucher cancelled by accident.

## Tips

- Use individual logins so the log names the right person. See [Roles and permissions](/docs/security/roles/).
- Keep [backups](/docs/security/backups/). The log is part of your company file.
