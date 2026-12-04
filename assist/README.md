# Assist: Voice Entry and Scan Bill

Offline helpers that turn speech or a bill into a **draft** voucher. Nothing
is posted until the user opens the draft and submits it. No AI service and
no internet is needed, except a one-time download of the speech model.

| Folder      | What it does                                                                                |
| ----------- | ------------------------------------------------------------------------------------------- |
| `common/`   | GSTIN checksum and OCR repair, Indian amounts, spoken numbers, fuzzy name matching          |
| `billScan/` | e-invoice signed QR (JWT) and UPI QR parsing, field extraction from bill text, merging both |
| `voice/`    | Rule-based parser for spoken commands (English and Hinglish)                                |
| `draft/`    | Creates unsubmitted SalesInvoice, PurchaseInvoice and Payment docs                          |

Browser-side engines live in `src/utils/assist/` (jsQR, pdf.js, Tesseract.js,
Whisper via transformers.js) and the screens in `src/pages/Assist/`. The
engine files are shipped with the app by `build/scripts/assistAssets.mjs`.

`isAssistEnabled()` in `src/utils/assist/index.ts` is the single switch for
both features, for a future licence check.

Not done yet: verifying the IRP signature on e-invoice QR codes (needs the
IRP public key as a versioned data file), Hindi OCR data, and line-item
tables from OCR (a scanned bill becomes one line with the bill's taxable
value).
