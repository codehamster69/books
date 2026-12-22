---
title: Backups
description: Make and restore backups of your company.
sidebar:
  order: 4
---

Your books are one file on your computer, so a backup protects you from a failed disk, a stolen laptop or a mistake.

In **Settings > System** there are two sections: **Backup Outside This Computer** and **Backups on This Computer**.

## Backup outside this computer

Choose one or both:

- **Google Drive.** Choose **Sign in with Google**. It opens your browser.
- **Second folder.** A pen drive, a second disk, an office server, or the Google Drive, OneDrive, Dropbox or iCloud folder on this computer. Cloud folders that Ledra finds are offered as buttons.

One setup covers every company opened on that computer.

If you see **Sign in with Google**, your version has direct Google Drive backup. In every version, you can use **Second folder** with the Google Drive for desktop app.

### When copies are made

- Within a minute of opening a company.
- Once an hour while the company is open and has changed.
- When you close the company.
- When you choose **Back Up Now**.

A failed copy is retried, about every 10 minutes while the company is open. The status line shows **Safe as of** a time, or the error. If copies have failed for 3 days, Ledra tells you when you open it.

Each copy is checked after it arrives.

### What is kept

Ledra keeps the newest copy of each of the last 14 days that have copies, and of each of the last 12 months. One computer never deletes another computer's copies.

### In Google Drive

Copies are in the folder **Ledra Backups/&lt;company&gt; (&lt;id&gt;)**. Ledra can only see files it made, not the rest of your Drive. Copies go straight from your computer to your own Google account. We never receive them.

### Backup password

A **Backup password** is optional. It needs 8 or more characters and encrypts new copies (AES-256). **If you lose it, nobody can open those copies.** Older copies keep the password they were made with.

Without a password, a copy is an ordinary `.gz` of the company file.

### Turning it off

**Turn Off** stops backups on that computer. Copies already made stay.

To remove Ledra's access to your Google account completely, go to **Google Account > Security > third-party connections**. This stops Google Drive backup on all your computers.

## Backups on this computer

Ledra keeps automatic daily copies (the last 14) and copies made when you close a company (the last 10). This works for companies in any folder. Each copy is checked, and a damaged company is never copied over good backups.

**Restore** in the list replaces the current data. Ledra saves a safety copy first.

A backup on the same disk is not enough. Set up a backup outside this computer too.

## Restoring from a backup

This works on a new computer or the same one.

1. On the start screen, choose **Restore from Backup**.
2. Pick **Google Drive**, a folder, or a backup file (`.gz`, `.enc` or `.books.db`).
3. Pick the company and the date.

The backup opens as a new company file. It never replaces an existing one. Enter your licence key separately.

## On a LAN and with users

Only the host computer makes backups. If you have users, only an **Admin** can change backup settings or restore a backup from Settings.
