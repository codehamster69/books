# Ledra website, licence portal and key server

One Cloudflare Worker serves everything at one address:

- the product site and docs (static files built from `../website`),
- the licence portal: `/login`, `/buy`, `/account`, `/reseller`, `/admin`
  (pages in `../website/src/pages`, API in `src/`),
- what the desktop app calls: `/trial` and `/api/app/checkin`.

Data lives in Cloudflare D1 (SQLite). On the free plan this costs nothing at
Ledra's scale (100,000 requests a day, 5 GB of D1).

## How a sale works

1. The customer signs in with a code sent to their email (no passwords).
2. On `/buy` they enter business name, state, mobile and an optional GSTIN.
   The Worker prices the order itself (plan price + GST, CGST/SGST inside
   the seller's state, IGST outside) and opens a Cashfree order for exactly
   that amount.
3. Cashfree's checkout takes UPI, cards or netbanking, then:
   - Cashfree calls `/api/webhooks/cashfree` (signature checked with the
     secret key), and
   - the customer's browser returns to `/account?order=…`, which also asks
     Cashfree directly, in case the webhook is slow.
4. Whichever arrives first fulfils the order, **exactly once**: invoice
   number (`LED/26-27/00001`, restarting each financial year), a signed
   key, commission for the referring partner, and an email with the key.
   A payment for any other amount issues nothing and is logged.
5. The key and a printable GST invoice are in the customer's account.

Renewals start the day after the current key ends, so renewing early loses
nothing. Keys are the same offline `LEDRA1.…` keys the app has always
checked (`utils/licence/index.ts`); the server signs them with the private
key, the app verifies with the public key.

## Partners (resellers)

- Anyone signed in can apply at `/reseller`. You approve them in `/admin`
  and set two numbers per partner: **commission %** (on the pre-GST price of
  sales through their link `/r/<code>`, including the customer's later
  renewals) and **partner discount %** (for buying licences in bulk).
- Bulk licences are "credits": unused until the partner gives one to a
  customer, which signs a key in the customer's name and emails it.
- Commission is recorded as pending. You pay it yourself (UPI or bank) and
  mark it paid in `/admin` with the reference. Withdrawing a key voids its
  unpaid commission.

## Admin

`/admin` is for emails listed in `ADMIN_EMAILS`, and they also need the
6-digit code from an authenticator app (`ADMIN_TOTP_SECRET`); without that
secret, admin sign-in is refused. Each authenticator code works once. Admin sessions last 12 hours. Everything an admin does is in the
audit log.

From the console: sales and GST collected this month and financial year,
orders and invoices, search keys, see each key's computers, withdraw or
restore keys (refunds), issue keys by hand (bank transfer, cash, free
keys), approve partners and set their rates, give partners free licences,
and mark commission paid.

## Devices and withdrawn keys

With `LICENCE_SERVER_URL` set in `utils/licence/keys.ts`, the app checks in
when it starts and when a key is entered. It sends the key's SHA-256 (never
the key), a hashed machine id, the computer's name and the app version. The
customer sees these computers in their account. The answer says whether the
key has been withdrawn, signed with the licence key, so nobody can fake a
withdrawal. Offline, nothing changes. Keys aren't tied to one computer.

## One-time setup (Rohan)

Everything below is one-off; afterwards a push to `master` can deploy.

1. **Signing key** (on your own computer, never in chat or the cloud):
   `node licence-server/scripts/generate-keypair.mjs ~/ledra-licence-private.key`
   Paste the printed public key into `utils/licence/keys.ts`. Back up the
   private key offline.
2. **Domain.** Buy it (e.g. `ledra.in`) and add it to Cloudflare.
3. **Cloudflare** (free account):
   ```sh
   cd licence-server && npm ci
   npx wrangler login
   npx wrangler d1 create ledra        # paste the id into wrangler.toml
   npm run db:migrate
   (cd ../website && npm ci && npm run build)
   npx wrangler deploy
   npx wrangler secret put LICENCE_PRIVATE_KEY   # contents of the key file
   npx wrangler secret put LICENCE_PUBLIC_KEY
   npx wrangler secret put SESSION_SECRET        # openssl rand -hex 32
   npx wrangler secret put ADMIN_TOTP_SECRET     # base32; add the same secret to your authenticator app
   ```
   Then add the domain as a Custom Domain of the `ledra` Worker.
4. **`wrangler.toml` [vars]:** `SITE_URL`, `ADMIN_EMAILS` (your email),
   `SELLER` (legal name, GSTIN, state code, address, email: printed on every
   invoice), `PLANS` (price in paise before GST), `MAIL_FROM`.
5. **Email:** a Resend account with the domain verified;
   `npx wrangler secret put RESEND_API_KEY`. Sign-in codes need this.
6. **Cashfree:** finish KYC, then in the dashboard create API keys and a
   webhook to `https://<domain>/api/webhooks/cashfree` for payment success.
   ```sh
   npx wrangler secret put CASHFREE_APP_ID
   npx wrangler secret put CASHFREE_SECRET_KEY
   ```
   Test with `CASHFREE_ENV = "sandbox"` and `ALLOW_SANDBOX = "1"` first
   (test payments then issue real keys, so withdraw them afterwards), then
   set `"production"` and remove `ALLOW_SANDBOX`. The portal refuses orders
   in sandbox mode, or while `SELLER` has no name, GSTIN or state code.
7. **GSTIN lookup (optional):** the app's party form fills the registered
   name, status and address from a GSTIN, like Tally. It goes through
   `/api/app/gstin`, which asks Cashfree's GSTIN verification (part of
   Cashfree's Verification Suite, billed per lookup, with its own keys) and
   caches answers in D1 for 7 days. Without these keys the app still checks
   GSTINs offline and says online lookup is off.
   ```sh
   npx wrangler secret put CASHFREE_VERIFY_CLIENT_ID
   npx wrangler secret put CASHFREE_VERIFY_CLIENT_SECRET
   ```
   Uses the same `CASHFREE_ENV` (sandbox or production). Limits: 300
   lookups a day per licence, 20 per trial computer.
8. **App:** set `LICENCE_SERVER_URL` and `LICENCE_BUY_URL`
   (`https://<domain>/buy`) in `utils/licence/keys.ts`.

Manual keys without the portal still work:
`node licence-server/scripts/issue-key.mjs ~/ledra-licence-private.key --name "Firm" --expires 2027-12-31`
(those keys don't show in anyone's account).

## Developing

```sh
cd licence-server && npm ci
npm test              # Workers runtime + D1, 40+ tests incl. races and forgery
npm run typecheck
cp .dev.vars.example .dev.vars   # local secrets, never committed
npm run db:migrate:local
(cd ../website && npm run build) && npm run dev
```

With `DEV_MODE=1` and `PAYMENT_PROVIDER=fake` (only on localhost) the
sign-in code is shown on screen and payments are pretend.

## Limits, honestly

Ledra is AGPL, so the source is public and anyone can build a copy without
the check. Keys are not tied to a computer. The licensee's name is shown in
the app, which discourages sharing. What customers pay for is reliable,
quick compliance updates.
