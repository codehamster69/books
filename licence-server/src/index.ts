/**
 * Ledra licence portal API. On Vercel, website/api/server.ts runs this for
 * the paths website/vercel.json sends to it; every other page is static:
 *
 *   /api/auth/*          sign in with an emailed code
 *   /api/me/*            customer: profile, keys, devices, invoices
 *   /api/orders          buy, renew, bulk partner licences (Razorpay)
 *   /api/reseller/*      partner dashboard, allocate licences
 *   /api/admin/*         admin console
 *   /api/webhooks/<p>    payment provider webhooks
 *   /api/cron/daily      upkeep: missed payments, refunds, old rows
 *   /api/app/checkin     desktop app: device + revocation check
 *   /api/app/gstin       desktop app: GSTIN name/address lookup (cached)
 *   /trial               desktop app: one trial per computer
 *   /invoice/<order>     printable receipt or GST invoice
 *   /r/<code>            partner referral link
 *
 * Data lives in Turso / libSQL (src/schema.ts). See README.md for setup.
 */
import * as account from './account.js';
import * as admin from './admin.js';
import * as app from './app.js';
import * as gstin from './gstin.js';
import {
  accountFor,
  getSession,
  referralLink,
  requireAdmin,
  requireSession,
  signOut,
  startSignIn,
  verifySignIn,
} from './auth.js';
import { audit, Order, rateLimit } from './db.js';
import { Env, isDev } from './env.js';
import {
  checkSameOrigin,
  clientIp,
  HttpError,
  json,
  maskEmail,
  rateKey,
} from './http.js';
import { daily, settleOpenOrders } from './maintenance.js';
import { createOrder, fulfil, publicOrder } from './orders.js';
import { getProvider, providers } from './providers/index.js';
import * as reseller from './reseller.js';

export type { Env };

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = request.method;
  const dev = isDev(env, url);

  // ----- machine-to-machine (no cookies, no origin check) -----
  if (method === 'POST' && pathname === '/trial') {
    return app.trial(request, env);
  }
  if (method === 'POST' && pathname === '/api/app/checkin') {
    return app.checkin(request, env);
  }
  if (method === 'POST' && pathname === '/api/app/gstin') {
    return gstin.lookup(request, env);
  }
  const hook = pathname.match(/^\/api\/webhooks\/([a-z]+)$/);
  if (method === 'POST' && hook) {
    const provider = providers[hook[1]];
    if (
      !provider ||
      provider.name !== (env.PAYMENT_PROVIDER ?? '').toLowerCase()
    ) {
      return new Response('unknown provider', { status: 404 });
    }
    const raw = await request.text();
    const paid = await provider.parseWebhook(raw, request.headers, env);
    if (paid === 'bad-signature') {
      return new Response('bad signature', { status: 401 });
    }
    if (paid) {
      const result = await fulfil(env, paid, `webhook:${provider.name}`);
      // 200 for everything we understood, so the provider stops retrying.
      return json({ result });
    }
    return json({ result: 'ignored' });
  }
  if (method === 'GET' && pathname === '/api/plans') {
    return account.listPlans(env);
  }
  if (method === 'GET' && pathname === '/api/cron/daily') {
    return daily(env, getProvider(env, dev));
  }
  if (method === 'GET' && pathname === '/api/revoked') {
    return app.revokedList(env);
  }
  const ref = pathname.match(/^\/r\/([A-Za-z0-9]{4,20})$/);
  if (method === 'GET' && ref) {
    return referralLink(env, url, ref[1]);
  }

  // ----- browser routes: cookies, so refuse cross-site writes -----
  if (method !== 'GET' && method !== 'HEAD') {
    checkSameOrigin(request, url);
  }

  if (method === 'POST' && pathname === '/api/auth/start')
    return startSignIn(request, env, url);
  if (method === 'POST' && pathname === '/api/auth/verify')
    return verifySignIn(request, env, url);
  if (method === 'POST' && pathname === '/api/auth/logout')
    return signOut(request, env, url);

  const inv = pathname.match(/^\/invoice\/([A-Za-z0-9]{6,40})$/);
  if (method === 'GET' && inv) {
    return account.invoice(
      env,
      await requireSession(request, env, url),
      inv[1]
    );
  }

  if (pathname.startsWith('/api/me')) {
    const session = await requireSession(request, env, url);
    if (method === 'GET' && pathname === '/api/me')
      return account.me(env, session);
    if (method === 'POST' && pathname === '/api/me')
      return account.updateMe(request, env, session);
    if (method === 'GET' && pathname === '/api/me/licences') {
      // Paid but never came back from the payment page: finish it now.
      await settleOpenOrders(env, getProvider(env, dev), session.user.id).catch(
        (error) => console.error(error)
      );
      return account.myLicences(env, session);
    }
    if (
      method === 'POST' &&
      (pathname === '/api/me/devices/remove' ||
        pathname === '/api/me/devices/hide')
    )
      return account.removeDevice(request, env, session);
    if (method === 'GET' && pathname === '/api/me/orders')
      return account.myOrders(env, session);
  }

  if (pathname === '/api/orders' && method === 'POST') {
    const session = await getSession(request, env, url);
    return json(
      await createOrder(
        request,
        env,
        url,
        session,
        getProvider(env, dev),
        (email) => accountFor(request, env, email, false)
      )
    );
  }
  const ord = pathname.match(/^\/api\/orders\/([A-Za-z0-9]{6,40})$/);
  if (ord && method === 'GET') {
    // The buyer's browser comes back here after paying: ask the provider
    // too, in case the webhook is late. The order id is a long random
    // capability; without the buyer's session only the status is shown.
    await rateLimit(env.DB, `poll-ip:${rateKey(clientIp(request))}`, 240, 3600);
    const session = await getSession(request, env, url);
    let order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
      .bind(ord[1])
      .first<Order>();
    if (!order) {
      throw new HttpError(404, 'No such order.');
    }
    if (order.status === 'created' && order.provider !== 'fake') {
      const paid = await getProvider(env, dev).fetchPaid(
        { id: order.id, session: order.provider_session },
        env
      );
      if (paid && paid.orderId === order.id) {
        await fulfil(env, paid, 'return');
        order = (await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
          .bind(order.id)
          .first<Order>())!;
      }
    }
    if (session?.user.id === order.user_id) {
      return json({ order: publicOrder(order), mine: true });
    }
    return json({
      order: { id: order.id, status: order.status },
      email: maskEmail(order.email),
      mine: false,
    });
  }
  const devPay = pathname.match(/^\/api\/dev\/pay\/([A-Za-z0-9]{6,40})$/);
  if (devPay && method === 'POST') {
    if (!dev || env.PAYMENT_PROVIDER !== 'fake') {
      throw new HttpError(404, 'Not found.');
    }
    // Developer's machine only. Signed in: only your own orders; a buyer
    // without an account pays by the order's long random id.
    const session = await getSession(request, env, url);
    const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
      .bind(devPay[1])
      .first<Order>();
    if (!order || (session && order.user_id !== session.user.id)) {
      throw new HttpError(404, 'No such order.');
    }
    const result = await fulfil(
      env,
      {
        orderId: order.id,
        amount: order.total,
        currency: 'INR',
        ref: `FAKE${Date.now()}`,
      },
      'dev'
    );
    return json({ result });
  }

  if (pathname.startsWith('/api/reseller')) {
    const session = await requireSession(request, env, url);
    if (method === 'GET' && pathname === '/api/reseller')
      return reseller.dashboard(env, session);
    if (method === 'POST' && pathname === '/api/reseller/apply')
      return reseller.apply(request, env, session);
    if (method === 'POST' && pathname === '/api/reseller/payout')
      return reseller.updatePayout(request, env, session);
    if (method === 'POST' && pathname === '/api/reseller/allocate')
      return reseller.allocate(request, env, session);
  }

  if (pathname.startsWith('/api/admin/')) {
    const session = await requireAdmin(request, env, url);
    const p = pathname.slice('/api/admin'.length);
    let m: RegExpMatchArray | null;
    if (method === 'GET' && p === '/summary') return admin.summary(env);
    if (method === 'GET' && p === '/orders') return admin.listOrders(env, url);
    if (method === 'GET' && p === '/licences')
      return admin.listLicences(env, url);
    if (method === 'POST' && p === '/licences')
      return admin.issue(request, env, session);
    if (
      (m = p.match(/^\/licences\/([A-Za-z0-9]{6,40})\/devices$/)) &&
      method === 'GET'
    )
      return admin.licenceDevices(env, m[1]);
    if (
      (m = p.match(/^\/licences\/([A-Za-z0-9]{6,40})\/revoke$/)) &&
      method === 'POST'
    )
      return admin.revoke(request, env, session, m[1]);
    if (
      (m = p.match(/^\/licences\/([A-Za-z0-9]{6,40})\/unrevoke$/)) &&
      method === 'POST'
    )
      return admin.unrevoke(env, session, m[1]);
    if (
      (m = p.match(/^\/licences\/([A-Za-z0-9]{6,40})\/resend$/)) &&
      method === 'POST'
    )
      return admin.resendKey(env, session, m[1]);
    if (
      (m = p.match(/^\/licences\/([A-Za-z0-9]{6,40})\/devices\/remove$/)) &&
      method === 'POST'
    )
      return admin.removeDevice(request, env, session, m[1]);
    if (
      (m = p.match(/^\/licences\/([A-Za-z0-9]{6,40})\/limit$/)) &&
      method === 'POST'
    )
      return admin.setDeviceLimit(request, env, session, m[1]);
    if (method === 'GET' && p === '/resellers') return admin.listResellers(env);
    if (
      (m = p.match(/^\/resellers\/([A-Za-z0-9]{6,40})$/)) &&
      method === 'POST'
    )
      return admin.updateReseller(request, env, session, m[1]);
    if (
      (m = p.match(/^\/resellers\/([A-Za-z0-9]{6,40})\/credits$/)) &&
      method === 'POST'
    )
      return admin.grantCredits(request, env, session, m[1]);
    if (method === 'GET' && p === '/commissions')
      return admin.listCommissions(env, url);
    if (method === 'POST' && p === '/commissions/pay')
      return admin.payCommissions(request, env, session);
    if (method === 'GET' && p === '/audit') return admin.listAudit(env);
  }

  if (pathname.startsWith('/api/')) {
    return json({ error: 'Not found.' }, 404);
  }
  return new Response('Not found', { status: 404 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      return await route(request, env, url);
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message, ...error.extra }, error.status);
      }
      // eslint-disable-next-line no-console
      console.error(error);
      await audit(
        env.DB,
        'system',
        'error',
        url.pathname,
        String((error as Error)?.stack ?? error)
      ).catch(() => undefined);
      return json(
        { error: 'Something went wrong on our side. Please try again.' },
        500
      );
    }
  },
};
