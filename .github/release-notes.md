**Ledra** is GST-ready accounting for Indian businesses. This version corrects payroll rules and GSTR-9C. If you run payroll, please update before your next pay run.

## What's new

- **PF and ESI wages.** Special allowance and the employer's PF now go through the 50% wage test, as the Labour Ministry explained on 25 October 2026. PF, ESI, gratuity and bonus figures change for many people, and some who were above the PF or ESI wage limit may now fall under it. If you made your own allowance components, check their type under **Payroll > Salary Components**.
- **Professional tax in Bihar.** It comes from September's salary, not November's. Anyone missed in September pays in February, and nobody pays twice in a year.
- **Labour welfare fund.** Ledra adds the employer's minimum in Madhya Pradesh and Chhattisgarh, tells you when Chhattisgarh's fund may not apply because you have fewer than 10 workers, and takes Odisha's contribution in June and December. Shops in Kerala can turn on the separate shop workers' fund in Payroll settings.
- **GSTR-9C.** Table 9Q has rows for interest, late fee, penalty and the extra tax from Tables 10 and 11 of GSTR-9. Type these amounts yourself, because Ledra has no record of them.
- **Pay runs.** A submitted pay run no longer says its salaries are paid when they are not.

**Pay runs you already submitted keep their old figures.** Pay runs still in draft are worked out again when you open them. To correct a submitted one, cancel its salary payment, then the pay run, and make it again. If a month has several pay runs, start with the latest. If you have already filed PF or ESI for that month, ask your accountant first.

No chartered accountant has checked these rules yet. Bihar's month and the fund rules of Madhya Pradesh, Kerala and Chhattisgarh come from copies and websites, not from the official gazette. Compare the figures with your accountant before you file.

**Coming from a version before 0.41.1?** Some older entries keep wrong postings until you cancel them and enter them again. See the [notes for 0.41.1](https://github.com/codehamster69/books/releases/tag/v0.41.1).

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
