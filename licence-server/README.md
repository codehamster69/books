# Ledra licence keys and payments

Ledra is paid: a licence key unlocks changes to the books. Keys are checked
**offline** inside the app, so customers never depend on a server being up.

## How it fits together

1. A customer pays on the payment provider's page (UPI, cards, netbanking).
2. The provider calls this Worker's `/webhook`. The Worker checks the
   provider's signature, picks the plan by the amount paid, signs a key with
   the private Ed25519 key and emails it (if email is set up).
3. Anyone can also get their key again at `https://<worker>/key` by entering
   the payment ID and the email they paid with. The same payment always gives
   the same key, so the Worker needs no database.
4. In Ledra: Settings > Licence > paste the key > Activate.

Key format: `LEDRA1.<payload>.<signature>`, payload is JSON
`{ v, id, name, email, plan, issued, expires }`. See `utils/licence/index.ts`.

### Payment providers

The provider is a setting (`PAYMENT_PROVIDER` in `wrangler.toml`). Each one is
a small file in `src/providers/` that checks its webhook signature and looks
payments up; the licence rules don't change. Razorpay is built in. Adding
another (e.g. Cashfree) means one new file there.

### One trial per computer

The trial start is remembered in several places, and the earliest one wins:
`licence.json` in the app's data folder, plus the macOS keychain and
`~/Library/Preferences/.ledra-trial` on a Mac, the per-user registry and
`%LOCALAPPDATA%\.ledra\trial` on Windows, or two hidden files in the home
folder on Linux. Deleting the app's data folder or reinstalling doesn't
restart the trial, and a cleared store is written back. Dates in the future
are ignored, so editing a record can only shorten the trial.

Optional online check: with `LICENCE_SERVER_URL` set in
`utils/licence/keys.ts` and the `TRIALS` KV namespace set up, the app sends a
hashed machine id (never the raw id) to `/trial` in the background. The
server answers with a signed record of when it first saw that machine, so
even a wiped computer gets one trial. Offline, the app uses its local records.

### What the app does

| State | Can change books | When |
|---|---|---|
| Trial | yes | first 30 days on a computer |
| Active | yes | valid key, up to and including its expiry date |
| Grace | yes, with a banner | 15 days after expiry |
| Trial ended / Expired | **no, read-only** | after that |

Read-only still opens every company, all reports, printing and export. Only
writes are refused (one check in `DatabaseManager`'s write guard), so nobody
is ever locked out of their own data. Development and test runs skip
licensing unless `LEDRA_ENFORCE_LICENCE=1` is set. While
`LICENCE_PUBLIC_KEY` in `utils/licence/keys.ts` is empty, licensing is off in
every build.

Renewals: put a "Existing licence key (for renewal)" field named `renew_key`
on the Payment Page. A renewal's year starts where the old key ends.

Refunds and chargebacks: add the payment ID to `REVOKED_LICENCE_IDS` in
`utils/licence/keys.ts`; it takes effect when that customer updates the app.

## One-time setup (Rohan)

1. **Signing key.** On your own computer:
   `node licence-server/scripts/generate-keypair.mjs ~/ledra-licence-private.key`
   Paste the printed public key into `utils/licence/keys.ts`. Back up the
   private key file offline (e.g. a USB drive and a password manager). Never
   commit it or paste it in chat.
2. **Payment provider.** Create the account (KYC) and a payment page with
   fields `business_name` (and optionally `renew_key`). For Razorpay: create
   API keys and a webhook to `https://<worker>/webhook` for
   `payment.captured`, with its own secret.
3. **Cloudflare Worker** (free plan is enough):
   ```
   cd licence-server
   npx wrangler deploy
   npx wrangler secret put LICENCE_PRIVATE_KEY   # contents of the key file
   npx wrangler secret put LICENCE_PUBLIC_KEY
   # plus the provider's secrets, e.g. for Razorpay:
   npx wrangler secret put RAZORPAY_KEY_ID
   npx wrangler secret put RAZORPAY_KEY_SECRET
   npx wrangler secret put RAZORPAY_WEBHOOK_SECRET
   ```
   For the online trial check, create the KV namespace
   (`npx wrangler kv namespace create TRIALS`), add it to `wrangler.toml`, and
   set `LICENCE_SERVER_URL` in `utils/licence/keys.ts`.
   Set the real plans and prices (in paise) in `PLANS` in `wrangler.toml`.
   The amount paid must match a plan exactly, including GST if the page
   charges it.
4. **Email (optional).** A Resend account with a verified domain; set
   `RESEND_API_KEY` and `MAIL_FROM`. Without it, customers use the `/key` page
   (link it from the Payment Page's success message).
5. Set `LICENCE_BUY_URL` in `utils/licence/keys.ts` to the Payment Page link.

Manual keys (cash sales, partners, free keys):
`node licence-server/scripts/issue-key.mjs ~/ledra-licence-private.key --name "Firm" --expires 2027-12-31`

## Limits, honestly

Ledra is AGPL, so the source is public and anyone can build a copy without
the check. Keys are not tied to a computer (that would need an online
activation server). The licensee's name is shown in the app, which
discourages sharing. The trial records stop casual resets; someone who
finds and clears every store (and blocks the online check) can still reset it. What customers pay for is reliable, quick updates.
