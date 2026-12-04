---
title: Warnings when you first open Ledra
description: Why Windows or macOS shows a warning the first time you open Ledra, and how to open it safely.
sidebar:
  order: 2
---

The first time you open Ledra, Windows or macOS may show a warning such as "Windows protected your PC" or "Apple could not verify Ledra". **This is expected, and Ledra is safe to open.** You only need to do this once. After that, Ledra opens normally.

## Why the warning appears

Microsoft and Apple sell "code signing" certificates to software makers. Big companies pay for these every year. Ledra is made by a small independent developer in India, and for now we have chosen to keep that cost out of your price. Without the certificate, Windows and macOS cannot recognise who made the app, so they warn you to be careful.

The warning does not mean anything was found wrong with Ledra. It only means the app is new to them. To stay safe:

- Download Ledra only from the [Download page](/download) on this website. The buttons there go to our official GitHub releases.
- Never run a Ledra installer that someone sent you on WhatsApp or by email.

## Windows: "Windows protected your PC"

Microsoft Defender SmartScreen shows a blue box when you run the installer.

1. Click **More info** (the small link under the message).
2. Check that it says **App: Ledra-…-windows-x64.exe**.
3. Click **Run anyway**.

The installer then opens as usual. If your browser (Edge or Chrome) says the file "isn't commonly downloaded", click the **…** menu next to the download and choose **Keep**, then **Keep anyway**.

## macOS: "Apple could not verify Ledra is free of malware"

1. Open the disk image (the `.dmg` file) and drag **Ledra** into **Applications**.
2. Open Ledra from Applications. macOS shows the warning. Click **Done** (or **OK**). Do not click **Move to Bin**.
3. Open **System Settings** and go to **Privacy & Security**.
4. Scroll down to the **Security** section. You will see "Ledra was blocked to protect your Mac". Click **Open Anyway**. This button stays for about an hour after step 2.
5. Enter your Mac password, then click **Open Anyway** once more.

On macOS 13 Ventura or 14 Sonoma, you can instead **right-click** (or Control-click) Ledra in Applications, choose **Open**, then click **Open** in the box that appears.

### If macOS says "Ledra is damaged and can't be opened"

This message is misleading: the app is not damaged. It appears on some Macs when the file still carries the "downloaded from the internet" tag. Remove that tag:

1. Make sure Ledra is in **Applications**.
2. Open **Terminal** (press Command and Space, type Terminal, press Return).
3. Paste this line and press Return:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Ledra.app
   ```

4. Open Ledra again.

Which Mac file should I download? Choose **Apple silicon** (`mac-arm64`) for a Mac with an M1, M2, M3 or newer chip, and **Intel** (`mac-x64`) for older Macs. To check, open the Apple menu and choose **About This Mac**.

## Linux

Linux does not show this kind of warning. If the `.AppImage` does not open, right-click it, open **Properties**, and allow it to run as a program. Or run `chmod +x Ledra-*.AppImage` in a terminal.

## Updates

- **Windows and Linux:** Ledra tells you when a new version is ready and installs it when you restart.
- **macOS:** Ledra tells you when a new version is out and opens the Download page. Download it and drag it into Applications to replace the old one. Your companies are kept. You may see the warning above once more for the new version.

Still stuck? [Contact support](/support).
