# Ledra licence keys and payments

Ledra is paid: a licence key unlocks changes to the books. Keys are checked
**offline** inside the app, so customers never depend on a server being up.

## How it fits together

1. A customer pays on a Razorpay Payment Page (UPI, cards, netbanking).
2. Razorpay calls this Worker's webhook (`payment.captured`). The Worker
   checks Razorpay's signature, picks the plan by the amount paid, signs a key
   with the private Ed25519 key and emails it (if email is set up).
3. Anyone can also get their key again at `https://<worker>/key` by entering
   the payment ID and the email they paid with. The same payment always gives
   the same key, so the Worker needs no database.
4. In Ledra: Settings > Licence > paste the key > Activate.

Key format: `LEDRA1.<payload>.<signature>`, payload is JSON
`{ v, id, name, email, plan, issued, expires }`. See `utils/licence/index.ts`.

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
2. **Razorpay.** Create the account (KYC), then a Payment Page with fields
   `business_name` (and optionally `renew_key`). Create API keys
   (Settings > API Keys) and a webhook to `https://<worker>/razorpay/webhook`
   for the `payment.captured` event with its own secret.
3. **Cloudflare Worker** (free plan is enough):
   ```
   cd licence-server
   npx wrangler deploy
   npx wrangler secret put LICENCE_PRIVATE_KEY   # contents of the key file
   npx wrangler secret put LICENCE_PUBLIC_KEY
   npx wrangler secret put RAZORPAY_KEY_ID
   npx wrangler secret put RAZORPAY_KEY_SECRET
   npx wrangler secret put RAZORPAY_WEBHOOK_SECRET
   ```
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
discourages sharing. What customers pay for is reliable, quick updates.
