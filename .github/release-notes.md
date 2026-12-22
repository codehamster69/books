**Ledra** is GST-ready accounting for Indian businesses. We tried every screen of the app and fixed what was wrong. This version also has the hidden menu and Mac update fixes, and everything from 0.41.0: payroll, and the GST returns and company accounts that were still missing.

## What's new

- **Payments in the right direction.** A payment for a supplier's bill is now always money paid, also when the supplier is a customer too.
- **Reports on the right day.** Entries made on the 1st of a month, and entries made at night, now fall in the right month and day in reports, GST files and exports.
- **Balance Sheet and Profit and Loss.** Entries made directly on a group account are now counted, so both sides match.
- **Stock at cost.** Goods you make or move between places are valued at what they cost you, not at the selling price.
- **Counter sales (POS).** A shift closed with cash short or extra is posted the right way round. Customers in another state get IGST. A half-made bill stays when you look at another page.
- **Importing your Excel sheets.** Ledra reads ordinary column headings, dates such as 23/12/2026 and amounts such as ₹ 1,25,000.50, and tells you which cells it could not read.
- **Printed bills.** The amount in words is in lakh and crore. Bills in another currency show that currency everywhere.
- **Languages.** Choose the language under Settings, System. More of the app is in Hindi, Gujarati, Marathi and Tamil.
- **Dark mode.** Receipts are readable on screen again.
- **Many smaller fixes** in forms, lists, search, bank matching, settings and printing.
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

**Please check entries made with an older version.** They keep their old postings until you cancel them and enter them again:

- payments for bills of someone who is both your supplier and your customer: they may have been recorded as money received;
- goods you manufactured or moved: they may be valued at the selling price;
- counter shifts closed with cash short or extra: the difference was posted the wrong way round;
- counter sales to customers in another state: they carried CGST and SGST instead of IGST.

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
