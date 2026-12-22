/**
 * Once-a-day upkeep, started by Vercel Cron (website/vercel.json):
 *
 * - Payments we never heard about. A buyer can pay and close the browser
 *   before it returns here, and a webhook can be missing or lost. Every
 *   recent open order is checked with the payment provider, so nobody who
 *   paid is left without a key.
 * - Refunds. A key whose payment was refunded in full is withdrawn.
 * - Old rate-limit rows (they hold IP addresses) and expired sign-in codes
 *   and sessions are deleted.
 */
import { audit, Order, rateLimit } from './db.js';
import type { Env } from './env.js';
import { json } from './http.js';
import { revokeStatements } from './licences.js';
import { fulfil } from './orders.js';
import type { PaymentProvider } from './providers/types.js';

const DAY_MS = 86_400_000;
/** Razorpay orders older than this are not worth asking about again. */
const OPEN_ORDER_DAYS = 3;
/** Refunds are promised within 7 days; leave room for them to be made. */
const REFUND_DAYS = 15;
const AT_ONCE = 10;

/** Runs `work` on every item, a few at a time; one failure stops nothing. */
async function eachOf<T>(
  env: Env,
  items: T[],
  target: (item: T) => string,
  work: (item: T) => Promise<boolean>
): Promise<number> {
  let done = 0;
  for (let i = 0; i < items.length; i += AT_ONCE) {
    await Promise.all(
      items.slice(i, i + AT_ONCE).map(async (item) => {
        try {
          if (await work(item)) done++;
        } catch (error) {
          await audit(
            env.DB,
            'system',
            'maintenance.failed',
            target(item),
            String(error)
          ).catch(() => undefined);
        }
      })
    );
  }
  return done;
}

/**
 * Finishes recent orders that were paid without the server being told.
 * With `userId`, only that person's (when they open their account page).
 */
export async function settleOpenOrders(
  env: Env,
  provider: PaymentProvider,
  userId?: string
): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM orders WHERE status = 'created' AND provider = ?1
       AND provider_session != '' AND created_at > ?2 AND (?3 = '' OR user_id = ?3)
     ORDER BY created_at DESC LIMIT ?4`
  )
    .bind(
      provider.name,
      Date.now() - OPEN_ORDER_DAYS * DAY_MS,
      userId ?? '',
      userId ? 10 : 500
    )
    .all<Order>();
  return eachOf(
    env,
    results,
    (o) => o.id,
    async (order) => {
      const paid = await provider.fetchPaid(
        { id: order.id, session: order.provider_session },
        env
      );
      return (
        paid?.orderId === order.id &&
        (await fulfil(env, paid, 'recheck')) === 'fulfilled'
      );
    }
  );
}

/** Withdraws keys whose payment was given back in full. */
async function withdrawRefunded(env: Env, provider: PaymentProvider) {
  if (!provider.isRefunded) return 0;
  const { results } = await env.DB.prepare(
    `SELECT o.payment_ref, l.id AS licence_id
     FROM orders o JOIN licences l ON l.order_id = o.id
     WHERE o.status = 'paid' AND o.provider = ? AND o.paid_at > ?
       AND l.revoked_at IS NULL LIMIT 500`
  )
    .bind(provider.name, Date.now() - REFUND_DAYS * DAY_MS)
    .all<{ payment_ref: string; licence_id: string }>();
  return eachOf(
    env,
    results,
    (r) => r.licence_id,
    async (row) => {
      if (!(await provider.isRefunded!(row.payment_ref, env))) return false;
      await env.DB.batch(
        revokeStatements(env.DB, row.licence_id, 'Payment refunded', Date.now())
      );
      await audit(env.DB, 'system', 'licence.revoke', row.licence_id, {
        reason: 'Payment refunded',
        ref: row.payment_ref,
      });
      return true;
    }
  );
}

async function deleteStale(env: Env) {
  const now = Date.now();
  await env.DB.batch([
    // The longest rate-limit window is one day.
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(
      now - 2 * DAY_MS
    ),
    env.DB.prepare('DELETE FROM login_codes WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
  ]);
}

/**
 * GET /api/cron/daily. Needs no secret: it takes no input, returns only
 * counts, everything in it is safe to repeat, and it runs at most once in
 * ten minutes whoever calls it.
 */
export async function daily(env: Env, provider: PaymentProvider) {
  await rateLimit(env.DB, 'cron:daily', 1, 600);
  const settled = await settleOpenOrders(env, provider);
  const withdrawn = await withdrawRefunded(env, provider);
  await deleteStale(env);
  return json({ settled, withdrawn });
}
