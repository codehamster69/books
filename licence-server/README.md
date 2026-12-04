# Ledra website, licence portal and key server

Everything is one Vercel project (root directory `website/`):

- the product site and docs: static pages built by Astro from `../website`,
- the licence portal: `/login`, `/buy`, `/thanks`, `/account`, `/reseller`,
  `/admin` (pages in `../website/src/pages`, API code here in `src/`),
- what the desktop app calls: `/trial` and `/api/app/checkin`.

`website/api/server.ts` runs this code as one Vercel Function;
`website/vercel.json` sends `/api/*`, `/trial`, `/invoice/*` and `/r/*` to
it. Data lives in Turso (libSQL, SQLite in the cloud); tables are created
and updated automatically from `src/schema.ts` on the first request after a
deploy. On the free plans this costs nothing at Ledra's scale.

## How a sale works

1. On `/buy` the customer enters an email (or is already signed in),
   business name, state and mobile. The server prices the order itself
   (no GST while the seller has no GSTIN; with one, plan price + GST, CGST/SGST
   inside the seller's state, IGST outside) and opens a Razorpay order for
   exactly that amount.
2. Razorpay Checkout takes UPI, cards, netbanking or wallets, then:
   - Razorpay calls `/api/webhooks/razorpay` with `order.paid` (signature
     checked with the webhook secret), and
   - the browser goes to `/thanks?order=…`, which also asks Razorpay
     directly, in case the webhook is slow.
3. Whichever arrives first fulfils the order, **exactly once**: receipt or
   invoice number (`LED/26-27/00001`, restarting each financial year), a signed
   key, commission for the referring partner, and an email with the key.
   A payment for any other amount or Razorpay order issues nothing and is
   logged.
4. Signing in with that email shows the key and a printable receipt (a GST
   tax invoice once a GSTIN is set).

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

## Devices, the computer limit and withdrawn keys

A key works on up to `max_devices` computers at once (3 by default; the
admin can change it per key, and renewals keep it). The app activates a
key only with a signed "seat" answer from `/api/app/checkin`, bound to the
key, the computer's hashed id and a fresh nonce, and it checks in at start
and every 6 hours. A seat lasts 30 days from the last check-in (`SEAT_DAYS`
in `utils/licence/index.ts` and `src/licences.ts`): after that the app asks
to reconnect, and the server frees the seat. A key and its renewals share
one set of seats.

Customers see their computers in their account and can remove 3 a month
(`REMOVALS_PER_MONTH`); the admin can remove any number. Office computers
that connect to the main computer over the LAN use its licence and need no
seat. The check-in sends the key's SHA-256 (never the key), a hashed
machine id, the computer's name and the app version. The answer also says
whether the key has been withdrawn. Keys made by hand with
`scripts/issue-key.mjs` aren't on file, so they can't be activated; issue
keys from the admin console.

## One-time setup

Settings are Vercel environment variables (Project `ledra` > Settings >
Environment Variables); redeploy after changing them. `<site>` below is
the site's address, today `https://ledra.hokora.xyz`. It is set once, in
`SITE_URL`; to move to an own domain later, add the domain to the Vercel
project, change `SITE_URL`, and update the two URLs in
`utils/licence/keys.ts` for the next app release.

1. **Database.** In Vercel, Storage (or Marketplace) > Turso > create a free
   database and connect it to the `ledra` project. That adds
   `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
2. **Signing key** (on your own computer, never in chat or the cloud):
   `node licence-server/scripts/generate-keypair.mjs ~/ledra-licence-private.key`
   Put the private key in `LICENCE_PRIVATE_KEY` (type: Sensitive) and the
   public key in `LICENCE_PUBLIC_KEY` and in `utils/licence/keys.ts`. Back
   up the private key offline.
3. **Admin:** `ADMIN_EMAILS` (your email) and `ADMIN_TOTP_SECRET` (base32;
   add the same secret to an authenticator app). Without it, admin sign-in
   is refused.
4. **Seller** (shown on the site and on receipts): `BUSINESS_LEGAL_NAME`,
   `BUSINESS_ADDRESS`, `BUSINESS_STATE_CODE` (e.g. `08`), `BUSINESS_EMAIL`,
   `BUSINESS_PHONE`, and `BUSINESS_GSTIN` once registered (then GST is
   charged and tax invoices are issued). `PLANS` holds the price in paise.
5. **Email:** a Resend account with the domain verified; `RESEND_API_KEY`
   and `MAIL_FROM` (e.g. `Ledra <keys@<your domain>>`). Sign-in codes and
   keys need this.
6. **Razorpay:** once the account is activated, create API keys and a
   webhook to `https://<site>/api/webhooks/razorpay` for the
   `order.paid` event with a secret of your choice. Set `RAZORPAY_KEY_ID`,
   `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. With test keys
   (`rzp_test_…`) orders are refused unless `ALLOW_SANDBOX=1` (test payments
   then issue real keys, so withdraw them afterwards). Turn on automatic
   capture in Razorpay's payment settings.
7. **GSTIN lookup (optional):** the app's party form fills the registered
   name, status and address from a GSTIN, like Tally. It goes through
   `/api/app/gstin`, which asks Cashfree's GSTIN verification (Cashfree's
   Verification Suite: billed per lookup, its own keys, separate from
   payments) and caches answers for 7 days. Set
   `CASHFREE_VERIFY_CLIENT_ID` and `CASHFREE_VERIFY_CLIENT_SECRET`, plus
   `CASHFREE_ENV=production` (sandbox otherwise). Without them the app
   still checks GSTINs offline and says online lookup is off. Limits: 300
   lookups a day per licence, 20 per trial computer.
8. **App:** set `LICENCE_SERVER_URL` in `utils/licence/keys.ts` to
   `https://<site>` once the server is set up.

Cashfree also still works (`PAYMENT_PROVIDER=cashfree`, `CASHFREE_*`), as a
fallback.

Manual keys without the portal still work:
`node licence-server/scripts/issue-key.mjs ~/ledra-licence-private.key --name "Firm" --expires 2027-12-31`
(those keys don't show in anyone's account).

## Developing

```sh
cd licence-server && npm ci
npm test              # 59 tests on a real libSQL database, incl. races and forgery
npm run typecheck
(cd ../website && npm ci && npm run build) && npm run dev   # http://localhost:8787
```

`npm run dev` uses a local database file, pretend payments and shows
sign-in codes on screen.

## Limits, honestly

Ledra is AGPL, so the source is public and anyone can build a copy without
the check. Keys are not tied to a computer. The licensee's name is shown in
the app, which discourages sharing. What customers pay for is reliable,
quick compliance updates.
