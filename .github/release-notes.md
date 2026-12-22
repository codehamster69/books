**Ledra** is GST-ready accounting for Indian businesses. This version fixes the hidden menu and updating on a Mac. It also has everything from 0.41.0: payroll, and the GST returns and company accounts that were still missing.

## What's new

- **Bring the menu back.** When you hide the side menu, a button at the top of every page brings it back.
- **Version and updates.** Ledra shows its version at the bottom of the side menu and on the welcome screen. Click it to check for updates.
- **Updating on a Mac.** Version 0.37 and older show an error about a code signature when they try to update. Download this version and drag it into Applications to replace the old one: your companies are kept. From now on Ledra tells you about a new version and opens the download page.
- **Payroll.** Employees, monthly pay runs with PF, ESI, professional tax, labour welfare fund and income tax, payslips, PF and ESI files, the salary TDS return (Form 138, April to December) and payroll reports. Have your accountant check the first month's salaries, and check the PF and ESI files when you first upload them: we have not yet tried them on the portals.
- **More GST returns.** GSTR-4 for composition dealers, GSTR-9C, and accepting or rejecting suppliers' bills for the Invoice Management System (IMS).
- **Goods from abroad.** Enter the bill of entry to claim the IGST paid to customs, and add duty and freight to the cost of the goods.
- **GST credit you can't claim.** Tick it on the bill and it becomes part of the cost. Ledra also lists bills unpaid for 180 days, whose credit has to be given back.
- **Accounts for companies.** Balance Sheet and Profit and Loss in the Schedule III format, and the combined figures of several companies.
- **TDS and TCS files.** Return files for Forms 138, 140 and 143 now have short names, such as `138Q2.txt`, because the government's validator does not read the long names used before.

These returns and statements follow the GST portal's own offline tools and published rules, but no chartered accountant has checked them yet. Compare the figures with your accountant before you file.

**Changed on new bills:** goods from a supplier abroad no longer carry GST on the supplier's bill, because customs collects it. For composition dealers, GST on purchases is now a cost. Bills already posted stay as they are.

**Coming from a version before 0.40?** Those versions valued purchase receipts with GST included and posted goods returns the wrong way round. Such entries keep their old postings until you cancel them and enter them again.

## Which file do I need?

| Your computer                        | Download                         |
| ------------------------------------ | -------------------------------- |
| Windows 10 or 11 (64-bit)            | `Ledra-v…-windows-x64.exe`       |
| Mac with Apple silicon (M1 or newer) | `Ledra-v…-mac-arm64.dmg`         |
| Intel Mac                            | `Ledra-v…-mac-x64.dmg`           |
| Linux (any)                          | `Ledra-v…-linux-x86_64.AppImage` |
| Debian / Ubuntu                      | `Ledra-v…-linux-amd64.deb`       |

You can ignore the `.zip`, `.blockmap` and `.yml` files: Ledra uses them for updates.

## A warning when you first open Ledra is expected

These installers are not yet signed with a paid Microsoft or Apple certificate, so the first time you open Ledra:

- **Windows:** on "Windows protected your PC", click **More info**, then **Run anyway**.
- **macOS:** open Ledra, click **Done**, then go to **System Settings > Privacy & Security** and click **Open Anyway**.

Step-by-step help, including the fix if macOS says the app "is damaged": https://ledra.hokora.xyz/docs/getting-started/security-warnings/

Free for 30 days. Buy a licence at https://ledra.hokora.xyz/buy
