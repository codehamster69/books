import { describe, expect, it } from 'vitest';
import { totpAt } from '../src/crypto';
import { call, env, signIn, uniqueEmail } from './helpers';

describe('sign-in', () => {
  it('signs in with the emailed code and keeps a session', async () => {
    const cookie = await signIn(uniqueEmail());
    const me = await call('/api/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.data.isAdmin).toBe(false);
  });

  it('never shows the code outside a local dev server', async () => {
    const res = await call('/api/auth/start', {
      body: { email: uniqueEmail() },
      base: 'https://ledra.example',
    });
    expect(res.status).toBe(200);
    expect(res.data.devCode).toBeUndefined();
    const prod = await call('/api/auth/start', {
      body: { email: uniqueEmail() },
      env: { DEV_MODE: '' },
    });
    expect(prod.data.devCode).toBeUndefined();
  });

  it('uses a code once', async () => {
    const email = uniqueEmail();
    const start = await call('/api/auth/start', { body: { email } });
    const ok = await call('/api/auth/verify', {
      body: { email, code: start.data.devCode },
    });
    expect(ok.status).toBe(200);
    const again = await call('/api/auth/verify', {
      body: { email, code: start.data.devCode },
    });
    expect(again.status).toBe(400);
  });

  it('allows 5 guesses at most', async () => {
    const email = uniqueEmail();
    const start = await call('/api/auth/start', { body: { email } });
    const wrong = start.data.devCode === '000000' ? '111111' : '000000';
    const guesses = await Promise.all(
      Array.from({ length: 6 }, () =>
        call('/api/auth/verify', { body: { email, code: wrong } })
      )
    );
    expect(guesses.every((g) => g.status === 400)).toBe(true);
    const right = await call('/api/auth/verify', {
      body: { email, code: start.data.devCode },
    });
    expect(right.status).toBe(400);
  });

  it('does not accept a code for a different email', async () => {
    const a = uniqueEmail();
    const b = uniqueEmail();
    const start = await call('/api/auth/start', { body: { email: a } });
    await call('/api/auth/start', { body: { email: b } });
    const res = await call('/api/auth/verify', {
      body: { email: b, code: start.data.devCode },
    });
    expect(res.status).toBe(400);
  });

  it('rate-limits code requests per email', async () => {
    const email = uniqueEmail();
    let last = 0;
    for (let i = 0; i < 6; i++) {
      last = (await call('/api/auth/start', { body: { email } })).status;
    }
    expect(last).toBe(429);
    const res = await call('/api/auth/start', { body: { email } });
    expect(res.data.error).toMatch(/try again in 1[45] minutes/);
  });

  it('refuses cross-site and non-JSON writes', async () => {
    const cross = await call('/api/auth/start', {
      body: { email: uniqueEmail() },
      origin: 'https://evil.example',
    });
    expect(cross.status).toBe(403);
    const none = await call('/api/auth/start', {
      body: { email: uniqueEmail() },
      origin: null,
    });
    expect(none.status).toBe(403);
    const form = await call('/api/auth/start', {
      body: 'email=a@b.co',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    expect(form.status).toBe(415);
  });

  it('rejects forged and expired sessions', async () => {
    expect((await call('/api/me')).status).toBe(401);
    expect(
      (await call('/api/me', { cookie: `ledra_session=${'a'.repeat(64)}` }))
        .status
    ).toBe(401);
    const cookie = await signIn(uniqueEmail());
    await env.DB.prepare('UPDATE sessions SET expires_at = 0').run();
    expect((await call('/api/me', { cookie })).status).toBe(401);
  });

  it('signs out', async () => {
    const cookie = await signIn(uniqueEmail());
    await call('/api/auth/logout', { cookie, body: {} });
    expect((await call('/api/me', { cookie })).status).toBe(401);
  });

  it('keeps the admin console to admins', async () => {
    const user = await signIn(uniqueEmail());
    expect((await call('/api/admin/summary', { cookie: user })).status).toBe(
      403
    );
    const admin = await signIn('admin@example.com');
    expect((await call('/api/admin/summary', { cookie: admin })).status).toBe(
      200
    );
    // Removing the email from ADMIN_EMAILS ends admin rights at once.
    expect(
      (
        await call('/api/admin/summary', {
          cookie: admin,
          env: { ADMIN_EMAILS: '' },
        })
      ).status
    ).toBe(403);
  });

  it('asks admins for the authenticator code when set up', async () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const withTotp = { ADMIN_TOTP_SECRET: secret };
    const email = 'admin@example.com';
    const start = await call('/api/auth/start', { body: { email } });
    const noTotp = await call('/api/auth/verify', {
      body: { email, code: start.data.devCode },
      env: withTotp,
    });
    expect(noTotp.status).toBe(401);
    expect(noTotp.data.needTotp).toBe(true);
    const bad = await call('/api/auth/verify', {
      body: { email, code: start.data.devCode, totp: '000000' },
      env: withTotp,
    });
    expect(bad.status).toBe(401);
    const good = await call('/api/auth/verify', {
      body: {
        email,
        code: start.data.devCode,
        totp: await totpAt(secret, Math.floor(Date.now() / 30000)),
      },
      env: withTotp,
    });
    expect(good.status).toBe(200);
    expect(good.data.isAdmin).toBe(true);
  });

  it('caps wrong guesses per email even across new codes', async () => {
    const email = uniqueEmail();
    for (let round = 0; round < 3; round++) {
      await env.DB.prepare(
        "DELETE FROM rate_limits WHERE key LIKE 'code-%'"
      ).run();
      const start = await call('/api/auth/start', { body: { email } });
      const wrong = start.data.devCode === '000000' ? '111111' : '000000';
      for (let i = 0; i < 4; i++) {
        await call('/api/auth/verify', { body: { email, code: wrong } });
      }
    }
    await env.DB.prepare(
      "DELETE FROM rate_limits WHERE key LIKE 'code-%'"
    ).run();
    const start = await call('/api/auth/start', { body: { email } });
    const right = await call('/api/auth/verify', {
      body: { email, code: start.data.devCode },
    });
    expect(right.status).toBe(429);
  });

  it("a stranger's wrong guesses don't lock the owner out", async () => {
    const email = uniqueEmail();
    const stranger = { 'x-real-ip': '203.0.113.9' };
    await env.DB.prepare('DELETE FROM rate_limits').run();
    for (let i = 0; i < 12; i++) {
      await call('/api/auth/verify', {
        body: { email, code: '000000' },
        headers: stranger,
      });
      await call('/api/auth/start', { body: { email }, headers: stranger });
    }
    const blocked = await call('/api/auth/verify', {
      body: { email, code: '000000' },
      headers: stranger,
    });
    expect(blocked.status).toBe(429);
    const owner = { 'x-real-ip': '198.51.100.7' };
    const start = await call('/api/auth/start', {
      body: { email },
      headers: owner,
    });
    const right = await call('/api/auth/verify', {
      body: { email, code: start.data.devCode },
      headers: owner,
    });
    expect(right.status).toBe(200);
  });

  it('refuses admin sign-in without an authenticator outside development', async () => {
    const email = 'admin@example.com';
    await env.DB.prepare('DELETE FROM rate_limits').run();
    const base = 'https://ledra.example';
    // Codes aren't shown there, so plant a known one.
    await call('/api/auth/start', { body: { email }, base });
    const { codeHash } = await import('./probe-helpers');
    await env.DB.prepare('UPDATE login_codes SET code_hash = ? WHERE email = ?')
      .bind(await codeHash(email, '123456'), email)
      .run();
    const res = await call('/api/auth/verify', {
      body: { email, code: '123456' },
      base,
    });
    expect(res.status).toBe(403);
  });

  it('accepts each authenticator code only once', async () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const withTotp = { ADMIN_TOTP_SECRET: secret };
    const email = 'admin@example.com';
    const totp = await totpAt(secret, Math.floor(Date.now() / 30000));
    await env.DB.prepare('DELETE FROM counters WHERE name LIKE ?')
      .bind('totp:%')
      .run();
    await env.DB.prepare('DELETE FROM rate_limits').run();
    const first = await call('/api/auth/start', { body: { email } });
    const ok = await call('/api/auth/verify', {
      body: { email, code: first.data.devCode, totp },
      env: withTotp,
    });
    expect(ok.status).toBe(200);
    const second = await call('/api/auth/start', { body: { email } });
    const replay = await call('/api/auth/verify', {
      body: { email, code: second.data.devCode, totp },
      env: withTotp,
    });
    expect(replay.status).toBe(401);
  });

  it('refuses control characters in names', async () => {
    const cookie = await signIn(uniqueEmail());
    const res = await call('/api/me', {
      cookie,
      body: { business_name: 'Shop\r\nBcc: x@y.z' },
    });
    expect(res.status).toBe(400);
  });
});
