---
title: Set up payroll
description: Add your employees, their salaries, and the PF, ESI and tax settings.
sidebar:
  order: 1
---

Payroll shows for companies in India. Only Admins, Accountants, and people whose custom role allows pay runs can see salaries.

## Settings

1. Open **Payroll > Payroll Settings**.
2. Turn on **PF**, **ESI**, professional tax and the labour welfare fund if your business is registered for them, and choose the **state** you work in.
3. Choose how a day's pay is counted: the days in the month, 30 days, or 26 days.

Shops in Kerala pay the monthly shop workers' fund instead of the labour welfare fund. Tick **Pays Kerala Shop Workers' Fund Instead** if yours is one.

## What counts as wages

PF, ESI and gratuity are worked out on wages, not on the whole salary. Basic salary and dearness allowance count in full. Allowances such as house rent, conveyance and special allowance, together with the employer's PF, count only for the part that is over half of everything. **Payroll > Salary Components** shows how each part of the salary is treated.

Special allowance and the employer's PF are treated this way from version 0.41.2. Pay runs submitted before that keep the figures they were submitted with. To correct one, cancel it and make it again.

If you raise a salary from an earlier date, add the pay for the past months as **Arrears of a Raise**. PF is taken on it, but not ESI. Use **Arrears** for any other wages paid late: both PF and ESI are taken on those.

## Employees

1. Open **Payroll > Employees** and add each person with their date of joining and date of birth.
2. Add their salary, one line for each part, such as Basic Salary and House Rent Allowance. For someone paid by the day, enter the pay for one day.
3. Add the PAN, UAN, ESI number and bank account if you have them. Ledra tells you later if one is needed for a file.

## If you start in the middle of the year

Income tax is worked out on the whole year from April. Open **Payroll > Income Tax Details**, add the employee, and enter the **taxable salary not in Ledra** and the **tax already deducted on it**. Without this the tax comes out too low, and the pay run says so.

The same page holds the choice of old or new tax regime and the investments an employee has declared.
