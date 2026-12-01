# Report benchmark

From the repository root, use the Electron runtime that matches the installed
better-sqlite3 binary. The default database directory, `dbs/`, is gitignored.

```sh
export PATH=/Users/rohan/.local/share/fnm/node-versions/v20.18.1/installation/bin:$PATH
scripts/runner.sh scripts/bench/seed.ts 100000
scripts/runner.sh scripts/bench/run.ts dbs/bench-100000.db

scripts/runner.sh scripts/bench/seed.ts 500000
scripts/runner.sh scripts/bench/run.ts dbs/bench-500000.db
```

The seed takes a voucher count and an optional output path. It sets up a
file-backed Indian company and populates vouchers, child records and ledger
postings in batches. Each ten vouchers include three sales invoices, two
purchase invoices and five journals. The fixture uses 120 parties across
four states, 120 items and 5%, 12% and 18% tax templates. Dates span April
2020 through March 2025. Use a fresh output path for each seed. The runner
can reuse the same file across runs.

The runner opens the supplied company and times the report classes through
`initialize()`, including querying, formatting cells and constructing the
rows the UI receives. It excludes startup, migration, Vue rendering and
painting. It runs the following workloads once, in table order, on one open
connection.

| Workload                       | Filters and work measured                                                                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trial Balance                  | April 2024 through March 2025, including the report's opening and closing buckets                                                                                           |
| Profit and Loss, Balance Sheet | Twelve monthly columns ending March 2025                                                                                                                                    |
| General Ledger                 | First page for FY 2024–25, once for all accounts and once for Debtors                                                                                                       |
| GSTR-1                         | Registered customers (B2B), January through March 2025, followed by JSON export with a SHA-256 prefix for comparison                                                        |
| Dashboard                      | FY 2024–25 cash flow and its account check, income and expenses, top expenses, and unpaid sales and purchases including the outstanding-amount reads used to count invoices |

Use the same seeded file, runner, runtime and workload order for both
revisions. The GL on the original revision materializes every matching row
to display its first page. A timing marked with an error is a failed workload.
