/**
 * Plain-text emails through Resend (RESEND_API_KEY + MAIL_FROM). Without
 * them nothing is sent; on a developer machine the message is logged.
 */
import type { Env } from './env.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** Returns true when the provider accepted the message. */
export async function sendMail(env: Env, mail: Mail): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) {
    if (env.DEV_MODE === '1') {
      // eslint-disable-next-line no-console
      console.log(`[mail to ${mail.to}] ${mail.subject}\n${mail.text}`);
    }
    return false;
  }
  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
      }),
    });
  } catch (error) {
    // A key is already issued when it is mailed: a mail outage must not
    // turn a finished purchase into an error page.
    // eslint-disable-next-line no-console
    console.error(`Email to ${mail.to} failed: ${String(error)}`);
    return false;
  }
  if (!response.ok) {
    // eslint-disable-next-line no-console
    console.error(`Email to ${mail.to} failed: ${response.status}`);
  }
  return response.ok;
}

const SIGN = '\n\nLedra\n';

export const mails = {
  code: (env: Env, to: string, code: string): Mail => ({
    to,
    subject: `${code} is your Ledra sign-in code`,
    text: `Your Ledra sign-in code is ${code}\n\nIt works for 10 minutes. If you did not ask for it, ignore this email; nobody can sign in without the code.${SIGN}`,
  }),

  key: (
    env: Env,
    to: string,
    l: {
      business_name: string;
      plan_name: string;
      expires_date: string | null;
      key: string;
    }
  ): Mail => ({
    to,
    subject: 'Your Ledra licence key',
    text: `Thank you for choosing Ledra.\n\nLicensed to: ${
      l.business_name
    }\nPlan: ${l.plan_name}\n${
      l.expires_date ? `Valid until: ${l.expires_date}` : 'Does not expire'
    }\n\nOpen Ledra, go to Settings > Licence and paste this key:\n\n${
      l.key
    }\n\nYou can see your keys, devices and invoices any time at ${
      env.SITE_URL
    }/account${SIGN}`,
  }),

  credits: (env: Env, to: string, quantity: number): Mail => ({
    to,
    subject: `${quantity} Ledra licence${
      quantity === 1 ? '' : 's'
    } added to your partner account`,
    text: `Your payment is confirmed and ${quantity} licence${
      quantity === 1 ? ' is' : 's are'
    } ready to give to your customers.\n\nAllocate them from ${
      env.SITE_URL
    }/reseller${SIGN}`,
  }),

  resellerDecision: (env: Env, to: string, approved: boolean): Mail => ({
    to,
    subject: approved
      ? 'Your Ledra partner account is approved'
      : 'About your Ledra partner application',
    text: approved
      ? `Welcome aboard. Your partner dashboard, referral link and partner pricing are at ${env.SITE_URL}/reseller${SIGN}`
      : `Thank you for applying. We can't approve your partner account right now. Reply to this email if you have questions.${SIGN}`,
  }),
};
