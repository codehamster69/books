/**
 * Buying: an order is priced and stored here first, the payment provider
 * only collects that exact amount, and `fulfil` turns a confirmed payment
 * into keys (or reseller credits), an invoice number and any commission,
 * exactly once.
 */
import type { Session } from './auth.js';
import { randomId, randomToken } from './crypto.js';
import { audit, getReseller, Licence, Order, rateLimit, User } from './db.js';
import { mails, sendMail } from './email.js';
import { Env, isDev } from './env.js';
import type { Statement } from './sql.js';
import {
  clientIp,
  rateKey,
  email as readEmail,
  GSTIN,
  HttpError,
  int,
  PHONE,
  readJson,
  text,
} from './http.js';
import { insertLicenceIf, makeLicence, NewLicence } from './licences.js';
import {
  commission,
  financialYear,
  findPlan,
  gstRate,
  indiaDate,
  invoiceNumber,
  quote,
  seller,
  STATES,
  term,
} from './pricing.js';
import type { PaidOrder, PaymentProvider } from './providers/types.js';

const MAX_CREDITS = 200;

/** POST /api/orders */
export async function createOrder(
  request: Request,
  env: Env,
  url: URL,
  session: Session | null,
  provider: PaymentProvider,
  /** Account for a buyer who is not signed in (from their email). */
  guest?: (email: string) => Promise<User>
) {
  const live = !isDev(env, url);
  const s = seller(env);
  if (live) {
    // Fail closed: never take money that can't be invoiced properly, and
    // never issue real keys for test-mode payments by accident.
    if (
      !s.name ||
      !STATES[s.state_code] ||
      (s.gstin && s.gstin.slice(0, 2) !== s.state_code)
    ) {
      throw new Error(
        'SELLER (name, state code; GSTIN if registered) must be set before taking orders.'
      );
    }
    if (provider.isTest(env) && env.ALLOW_SANDBOX !== '1') {
      throw new Error(
        `${provider.name} is in test mode (set ALLOW_SANDBOX=1 to test).`
      );
    }
  }
  const body = await readJson(request);
  const kind = body.kind;
  if (kind !== 'licence' && kind !== 'renewal' && kind !== 'credits') {
    throw new HttpError(400, 'Choose what to buy.');
  }
  let user: User;
  if (session) {
    user = session.user;
  } else {
    // Buying without an account: the key goes to this email, and signing
    // in with it later shows the key and invoice.
    if (kind !== 'licence' || !guest) {
      throw new HttpError(401, 'Please sign in.');
    }
    await rateLimit(env.DB, `order-ip:${rateKey(clientIp(request))}`, 10, 3600);
    user = await guest(readEmail(body));
    // Separate from the owner's own limit, so strangers ordering with
    // someone's email can't lock that person out of buying.
    await rateLimit(env.DB, `order-guest:${user.id}`, 5, 3600);
  }
  if (session) {
    await rateLimit(env.DB, `order:${user.id}`, 20, 3600);
  }
  const plan = findPlan(
    env,
    text(body, 'plan_id', { min: 1, max: 40, label: 'Plan' })
  );
  if (!plan) {
    throw new HttpError(400, 'That plan is not on sale.');
  }
  const business_name = text(body, 'business_name', {
    min: 2,
    max: 120,
    label: 'Business name',
  });
  const gstin = text(body, 'gstin', {
    max: 15,
    pattern: GSTIN,
    label: 'GSTIN',
  }).toUpperCase();
  const state_code = text(body, 'state_code', {
    min: 2,
    max: 2,
    label: 'State',
  });
  if (!STATES[state_code]) {
    throw new HttpError(400, 'Choose your state.');
  }
  if (gstin && gstin.slice(0, 2) !== state_code) {
    throw new HttpError(
      400,
      'The GSTIN belongs to a different state than the one chosen.'
    );
  }
  const phone = text(body, 'phone', {
    min: 10,
    max: 10,
    pattern: PHONE,
    label: 'Mobile number',
  });
  const address = text(body, 'address', { max: 300, label: 'Address' });

  let quantity = 1;
  let discount = 0;
  let renewId: string | null = null;
  let referrer: string | null = null;

  if (kind === 'credits') {
    const reseller = await getReseller(env.DB, user.id);
    if (reseller?.status !== 'approved') {
      throw new HttpError(
        403,
        'Only approved partners can buy licences in bulk.'
      );
    }
    quantity = int(body, 'quantity', 1, MAX_CREDITS);
    discount = reseller.discount_pct;
  } else {
    if (kind === 'renewal') {
      renewId = text(body, 'renew_licence_id', {
        min: 6,
        max: 40,
        label: 'Licence',
      });
      const old = await env.DB.prepare(
        'SELECT * FROM licences WHERE id = ? AND owner_id = ?'
      )
        .bind(renewId, user.id)
        .first<Licence>();
      if (!old || old.revoked_at) {
        throw new HttpError(400, 'That licence is not yours to renew.');
      }
      if (!old.expires_date) {
        throw new HttpError(400, 'That licence never expires.');
      }
    }
    if (user.referred_by && user.referred_by !== user.id) {
      const r = await getReseller(env.DB, user.referred_by);
      referrer = r?.status === 'approved' ? r.user_id : null;
    }
  }

  const rate = gstRate(env);
  const q = quote(plan, quantity, discount, rate, s.state_code, state_code);
  const id = randomId('LD', 18);
  const now = Date.now();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO orders (id, user_id, kind, plan_id, plan_name, months, quantity, unit_price, taxable,
         cgst, sgst, igst, total, renew_licence_id, referrer_id, email, business_name, gstin, state_code,
         phone, address, provider, seller_json, gst_rate, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      user.id,
      kind,
      plan.id,
      plan.name,
      plan.months,
      q.quantity,
      q.unit_price,
      q.taxable,
      q.cgst,
      q.sgst,
      q.igst,
      q.total,
      renewId,
      referrer,
      user.email,
      business_name,
      gstin,
      state_code,
      phone,
      address,
      provider.name,
      JSON.stringify(s),
      rate,
      now
    ),
    // Remember the details for next time (only for the signed-in owner:
    // a buyer without an account can't rewrite someone's saved profile).
    ...(session
      ? [
          env.DB.prepare(
            'UPDATE users SET business_name = ?, gstin = ?, state_code = ?, phone = ?, address = ? WHERE id = ?'
          ).bind(business_name, gstin, state_code, phone, address, user.id),
        ]
      : []),
  ]);

  const { session: providerSession, checkout } = await provider.createOrder(
    {
      id,
      amount: q.total,
      customer: { id: user.id, email: user.email, phone, name: business_name },
      returnUrl: `${env.SITE_URL}/thanks?order=${id}`,
      notifyUrl: `${env.SITE_URL}/api/webhooks/${provider.name}`,
      note: `${plan.name} x ${quantity}`,
    },
    env
  );
  await env.DB.prepare('UPDATE orders SET provider_session = ? WHERE id = ?')
    .bind(providerSession, id)
    .run();
  return { order_id: id, total: q.total, checkout };
}

export type FulfilResult = 'fulfilled' | 'already' | 'mismatch' | 'unknown';

/**
 * Applies a confirmed payment. Safe to call any number of times and from
 * the webhook and the customer's return at once: only the request that
 * flips the order to 'paid' (and holds its claim token) writes anything.
 */
export async function fulfil(
  env: Env,
  paid: PaidOrder,
  actor: string
): Promise<FulfilResult> {
  const db = env.DB;
  const order = await db
    .prepare('SELECT * FROM orders WHERE id = ?')
    .bind(paid.orderId)
    .first<Order>();
  if (!order) {
    await audit(db, actor, 'payment.unknown_order', paid.orderId, paid);
    return 'unknown';
  }
  if (order.status !== 'created') {
    return 'already';
  }
  if (
    paid.amount !== order.total ||
    paid.currency !== 'INR' ||
    (paid.session !== undefined && paid.session !== order.provider_session)
  ) {
    await audit(db, actor, 'payment.amount_mismatch', order.id, {
      paid,
      expected: order.total,
    });
    return 'mismatch';
  }

  const now = Date.now();
  const today = indiaDate(now);
  const claim = randomToken();
  const guard = '(SELECT claim FROM orders WHERE id = ?) = ?';
  const guardArgs = [order.id, claim];
  const fy = financialYear(today);
  const counter = `invoice:${fy}`;
  const prefix = (env.INVOICE_PREFIX || 'LED').slice(0, 3);
  const statements: Statement[] = [
    db
      .prepare(
        `UPDATE orders SET status = 'paid', claim = ?, payment_ref = ?, paid_at = ?
       WHERE id = ? AND status = 'created'`
      )
      .bind(claim, paid.ref, now, order.id),
    db
      .prepare(
        'INSERT INTO counters (name, value) VALUES (?, 0) ON CONFLICT (name) DO NOTHING'
      )
      .bind(counter),
    db
      .prepare(
        `UPDATE counters SET value = value + 1 WHERE name = ? AND ${guard}`
      )
      .bind(counter, ...guardArgs),
    db
      .prepare(
        `UPDATE orders SET invoice_no = ? || substr('00000' || (SELECT value FROM counters WHERE name = ?), -5)
       WHERE id = ? AND claim = ?`
      )
      .bind(`${prefix}/${fy}/`, counter, order.id, claim),
  ];
  // Fail loudly in tests if the format ever breaks the GST rules.
  invoiceNumber(prefix, fy, 1);

  let licence: NewLicence | undefined;
  if (order.kind === 'credits') {
    for (let i = 0; i < order.quantity; i++) {
      statements.push(
        db
          .prepare(
            `INSERT INTO credits (id, reseller_id, order_id, plan_name, months, created_at)
           SELECT ?, ?, ?, ?, ?, ? WHERE ${guard}`
          )
          .bind(
            randomId('C', 14),
            order.user_id,
            order.id,
            order.plan_name,
            order.months,
            now,
            ...guardArgs
          )
      );
    }
  } else {
    // A renewal extends the newest key in the chain, so paying twice for
    // the same licence adds two years instead of overlapping.
    let renewsId = order.renew_licence_id;
    let renewsExpiry: string | null = null;
    for (let i = 0; renewsId && i < 50; i++) {
      const old: {
        expires_date: string | null;
        renewed_by: string | null;
      } | null = await db
        .prepare('SELECT expires_date, renewed_by FROM licences WHERE id = ?')
        .bind(renewsId)
        .first();
      if (!old?.renewed_by) {
        renewsExpiry = old?.expires_date ?? null;
        break;
      }
      renewsId = old.renewed_by;
    }
    const t = term(today, order.months, renewsExpiry);
    licence = await makeLicence(env, {
      owner_id: order.user_id,
      email: order.email,
      business_name: order.business_name,
      plan_name: order.plan_name,
      issued_date: t.issued,
      expires_date: t.expires,
      source: 'order',
      order_id: order.id,
      reseller_id: order.referrer_id,
      renews_id: renewsId,
      note: '',
    });
    statements.push(insertLicenceIf(db, licence, now, guard, guardArgs));
    if (renewsId) {
      statements.push(
        db
          .prepare(
            `UPDATE licences SET renewed_by = ? WHERE id = ? AND renewed_by IS NULL AND ${guard}`
          )
          .bind(licence.id, renewsId, ...guardArgs)
      );
      // A renewal keeps any computer limit the admin set on the old key.
      statements.push(
        db
          .prepare(
            'UPDATE licences SET max_devices = (SELECT max_devices FROM licences WHERE id = ?) WHERE id = ?'
          )
          .bind(renewsId, licence.id)
      );
    }
    if (order.referrer_id) {
      const r = await getReseller(db, order.referrer_id);
      const amount =
        r?.status === 'approved'
          ? commission(order.taxable, r.commission_pct)
          : 0;
      if (amount > 0) {
        statements.push(
          db
            .prepare(
              `INSERT INTO commissions (id, reseller_id, order_id, amount, created_at)
             SELECT ?, ?, ?, ?, ? WHERE ${guard}`
            )
            .bind(
              randomId('K', 14),
              order.referrer_id,
              order.id,
              amount,
              now,
              ...guardArgs
            )
        );
      }
    }
  }

  await db.batch(statements);
  const won = await db
    .prepare('SELECT claim, invoice_no FROM orders WHERE id = ?')
    .bind(order.id)
    .first<{ claim: string; invoice_no: string }>();
  if (won?.claim !== claim) {
    return 'already';
  }
  await audit(db, actor, 'order.paid', order.id, {
    total: order.total,
    ref: paid.ref,
    invoice: won.invoice_no,
    licence: licence?.id,
  });
  if (licence) {
    await sendMail(env, mails.key(env, order.email, licence));
  } else {
    await sendMail(env, mails.credits(env, order.email, order.quantity));
  }
  return 'fulfilled';
}

/** Order as shown to its buyer. */
export function publicOrder(o: Order) {
  return {
    id: o.id,
    kind: o.kind,
    plan_name: o.plan_name,
    quantity: o.quantity,
    total: o.total,
    status: o.status,
    invoice_no: o.invoice_no,
    created_at: o.created_at,
    paid_at: o.paid_at,
    business_name: o.business_name,
  };
}
