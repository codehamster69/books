# Launch verification (December 2026)

What was checked before launch, against what, and what still needs a person.
Official government hosts (gst.gov.in, nic.in, incometaxindia.gov.in,
egazette.gov.in) often refuse requests from outside India, so some checks
used faithful copies of official files; each is labelled.

## TDS and TCS data (`regional/in/tds-rules`, `regional/in/tcs-rules`)

- Checked every rate, threshold, no-PAN rate and code against the Income-tax
  Act, 2025 as enacted (Gazette Extraordinary No. 265620, read from a mirror
  of the gazette PDF), the Finance Bill 2026 (indiabudget.gov.in) and the
  Annexure 2 code lists of Protean's Form 140 and Form 143 file formats
  (tinpan.proteantech.in, 22 July 2026). All matched.
- Fixed: four `newSection` labels made precise; TCS without PAN capped at 20%
  (s.397(2)(b)(ii)).
- Not re-read: the enacted Finance Act 2026 text (a secondary comparison shows
  no change to s.393/394 between Bill and Act), and the notification listing
  the luxury goods under s.394(1). `lastReviewed` stays empty for a CA.

## Form 140 / Form 143 files

- Ran Protean's official FVU 1.2 (Forms 138/140/143/144) on statements built
  by Ledra. The record layouts pass.
- Added pre-checks for what the FVU refuses: TAN check letter (T-FV-1010),
  PAN holder type (T-FV-2030), the responsible person's individual PAN
  (T-FV-2235), and under 85% of buyers with a PAN on Form 143 (T-FV-4276).
- Not exercised: challan matching against a real CSI file from the TIN site,
  which needs a real TAN.

## GST files

Checked against copies of the official schemas (GSTN GSTR-9 save schema, NIC
INV-01 v1.1 e-invoice schema) and India Compliance's production bulk e-way
bill generator:

- GSTR-9: export and SEZ rows carry IGST only; service HSN rows have no unit
  or quantity; empty HSN tables are left out.
- E-way bill bulk JSON: `actualFromStateCode` / `actualToStateCode`.
- E-invoice: seller location at most 50 characters.
- IRP results: the API's `ErrorDetails` list now reads as text.
- Not verified: the column headers of the IRP's bulk-download Excel, and the
  GSTR-9 offline tool's own JSON (its keys sit in compressed VBA).

## Tally export

No TallyPrime in the cloud, so the files were checked against Tally's
documented XML import format (help.tallysolutions.com/sample-xml and the
TallyPrime 3.0 schema changes) and round-tripped through Ledra's importer:
accounting vouchers state their view (OBJVIEW, PERSISTEDVIEW); Cash and
Profit & Loss A/c are altered, not created; GST ledgers carry TAXTYPE and
GSTDUTYHEAD; party ledgers carry TallyPrime 3.0+ GST registration and mailing
lists and bill-wise opening bills. A real TallyPrime import is still to do.

## Busy import

`importers/busy/tests/fixtures/demo-busy-backup.zip` is a made-up Busy
backup written as real Access (Jet 4) files by `scripts/busy-fixture/make.sh`.
Tests read it as a zip and as loose `.bds` files, including an older-Busy
year without HSNCode, extra columns, Hindi text and dates read in IST.

## Two-PC LAN

`node scripts/lan-sim/run.mjs` runs a host and two office computers as
separate processes over the machine's network address, through a proxy that
adds latency and cuts the network, and checks the company file with SQLite.
Both computers billing at once, a 5 s network drop, and a host crash and
restart keep unique numbers, balanced ledgers and every acknowledged invoice.
It also found that after a host restart the office computers were refused
("Sign in to open this company.") on every action; they now go back to the
sign-in screen. A fourth scenario checks that message. Still to do on real
hardware: two Windows PCs (firewall prompt).

## Live e-invoicing

No public IRP or GSP sandbox issues IRNs without signing up. The live
Adaequare server was reached and answers bad credentials the way Ledra
expects. A real sandbox IRN needs a sandbox account (Adaequare or NIC).
