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
- Enacted Finance Act 2026 (No. 4 of 2026, egazette.gov.in 269757, read from
  an Indian connection) and its corrigendum (271980, section renumbering
  only): s.394(1) TCS rates of 2% for liquor, tendu leaves, scrap and coal
  match Ledra. Its other TDS/TCS changes touch nothing Ledra computes
  (co-operative banks and accident-claim awards under s.393(4), Form 15G/15H
  through depositories, lower-deduction certificates, the no-PAN rule for
  property buyers from 1 October 2026).
- Luxury goods under s.394(1) Sl. 6: the ten items match CBDT Notification
  36/2025 (22 April 2025), carried into the 2025 Act; no newer notification
  found. `lastReviewed` stays empty for a CA.

## Form 140 / Form 143 files

- Ran Protean's official FVU 1.2 (Forms 138/140/143/144) on statements built
  by Ledra. The record layouts pass.
- Added pre-checks for what the FVU refuses: TAN check letter (T-FV-1010),
  PAN holder type (T-FV-2030), the responsible person's individual PAN
  (T-FV-2235), and under 85% of buyers with a PAN on Form 143 (T-FV-4276).
- Not exercised: challan matching against a real CSI file from the TIN site,
  which needs a real TAN.

## GST files

GSTR-9 was checked against a copy of GSTN's GSTR-9 save schema. The e-way
bill and e-invoice files were then checked against NIC's own files, read from
an Indian connection: `EWAY_BILL_SCHEMA.xlsx` and `EINVOICE_SCHEMA.xlsx`
(einvoice1.gst.gov.in, bulk tools page, updated 1 February 2026) and the NIC
API documentation (einv-apisandbox.nic.in, auth v1.04, generate IRN v1.03).

- GSTR-9: export and SEZ rows carry IGST only; service HSN rows have no unit
  or quantity; empty HSN tables are left out.
- E-way bill bulk JSON: every key matches NIC's attribute list, including
  `actualFromStateCode` / `actualToStateCode`.
- E-invoice: field names and lengths match NIC's schema; seller location at
  most 50 characters, buyer 100.
- Direct NIC API: login (Base64 JSON, RSA with the IRP public key, 32-byte
  AppKey, SEK decrypted with AES-256-ECB), the response fields (AckNo, AckDt,
  Irn, SignedInvoice, SignedQRCode, Status, EwbNo) and the eivital / eicore
  paths match. NIC documents `ErrorDetails` as a Base64 string, so Ledra now
  reads that as well as a plain list.
- GSTR-9 offline tool v2.2 (14 August 2026): its VBA was decoded and every
  key Ledra writes is one the tool reads and writes. From FY 2024-25 the tool
  leaves out the HSN differential-rate flag (`isconcesstional`), so Ledra
  does too.
- 22 December 2026, read on NIC's own pages (einv-apisandbox.nic.in and
  docs.ewaybillgst.gov.in): e-invoices for reverse charge purchases from
  suppliers without a GSTIN and for import of services (RCMDOM and RCMIMP,
  Notification 04/2026-Central Tax) are open from 15 December 2026 and
  mandatory from 1 January 2027 above the turnover limit. Field rules follow
  NIC's validations and samples; no file has been uploaded yet.
- E-way bill numbers have 14 digits from 1 January 2027 and Metro Rail is
  mode 6. The e-invoice API still takes modes 1 to 4, so Metro Rail works
  only through the e-way bill file.
- NIC says SEZWP will split into SEZWPA and SEZWPNA after a GSTN advisory.
  Ledra still sends SEZWP.
- Read in secondary sources only, and left for a CA to confirm: the list of
  reverse charge reminders (`gst-rules/rcm.json`), depreciation rates
  (`depreciation-rules`), MSME payment rules (`msme-rules`), and exports
  counting under B2C in GSTR-1 Table 12.
- Not verified: the IRP portal's
  bulk-download Excel needs a login; Ledra reads it by a list of column-name
  variants (`irpResponse.ts`).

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
