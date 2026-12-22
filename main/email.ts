import { App, safeStorage } from 'electron';
import fs from 'fs/promises';
import nodemailer from 'nodemailer';
import path from 'path';
import config from 'utils/config';
import { safeFileName } from 'utils/share';
import { saveHtmlAsPdf } from './saveHtmlAsPdf';

/**
 * Sending email through the user's own SMTP account (Gmail, Outlook, Zoho
 * or their host). Settings live in this computer's app config; the password
 * is encrypted with the OS keychain (safeStorage) and never sent back to the
 * renderer.
 */

export type SmtpSettings = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  fromName: string;
  fromEmail: string;
};

export type SmtpSettingsView = SmtpSettings & { hasPassword: boolean };

type StoredSmtp = SmtpSettings & { password?: string; encrypted?: boolean };

export type EmailAttachment = {
  filename: string;
  html: string;
  width: number;
  height: number;
};

export type EmailMessage = {
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  attachments?: EmailAttachment[];
};

export type SendResult = { ok: boolean; error?: string };

const KEY = 'smtp';

function readStored(): StoredSmtp | undefined {
  return (config as unknown as { get(key: string): unknown }).get(KEY) as
    | StoredSmtp
    | undefined;
}

function writeStored(value: StoredSmtp) {
  (config as unknown as { set(key: string, v: unknown): void }).set(KEY, value);
}

export function getSmtpSettings(): SmtpSettingsView | null {
  const stored = readStored();
  if (!stored) {
    return null;
  }

  const { password, encrypted, ...settings } = stored;
  void encrypted;
  return { ...settings, hasPassword: !!password };
}

/**
 * Saves settings; an empty password keeps the one already saved, unless the
 * server changed: a saved password goes only to the server it was typed for.
 */
export function saveSmtpSettings(settings: SmtpSettings, password?: string) {
  const stored = readStored();
  const sameServer = stored?.host === settings.host.trim();
  let saved: Pick<StoredSmtp, 'password' | 'encrypted'> = sameServer
    ? { password: stored?.password, encrypted: stored?.encrypted }
    : {};

  if (password) {
    const canEncrypt = safeStorage.isEncryptionAvailable();
    saved = canEncrypt
      ? {
          password: safeStorage.encryptString(password).toString('base64'),
          encrypted: true,
        }
      : { password, encrypted: false };
  }

  writeStored({
    host: settings.host.trim(),
    port: Number(settings.port) || 465,
    secure: !!settings.secure,
    user: settings.user.trim(),
    fromName: settings.fromName.trim(),
    fromEmail: settings.fromEmail.trim(),
    ...saved,
  });
}

function getTransport() {
  const stored = readStored();
  if (!stored?.host || !stored.user || !stored.password) {
    throw new Error(
      'Email is not set up. Add your SMTP details in Settings > Email.'
    );
  }

  const password = stored.encrypted
    ? safeStorage.decryptString(Buffer.from(stored.password, 'base64'))
    : stored.password;

  const transport = nodemailer.createTransport({
    host: stored.host,
    port: stored.port,
    secure: stored.secure,
    auth: { user: stored.user, pass: password },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
  });

  const from = stored.fromName
    ? { name: stored.fromName, address: stored.fromEmail || stored.user }
    : stored.fromEmail || stored.user;
  return { transport, from };
}

function toResult(error: unknown): SendResult {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, error: message };
}

export async function testSmtp(): Promise<SendResult> {
  try {
    const { transport } = getTransport();
    await transport.verify();
    return { ok: true };
  } catch (error) {
    return toResult(error);
  }
}

export async function sendEmail(
  message: EmailMessage,
  app: App
): Promise<SendResult> {
  const tempDir = await fs.mkdtemp(
    path.join(app.getPath('temp'), 'ledra-mail-')
  );

  try {
    const { transport, from } = getTransport();
    const attachments = [];
    for (const attachment of message.attachments ?? []) {
      const filename = `${safeFileName(attachment.filename)}.pdf`;
      const filePath = path.join(tempDir, filename);
      await saveHtmlAsPdf(
        attachment.html,
        filePath,
        app,
        attachment.width,
        attachment.height
      );
      attachments.push({ filename, path: filePath });
    }

    await transport.sendMail({
      from,
      to: message.to,
      cc: message.cc?.length ? message.cc : undefined,
      subject: message.subject,
      text: message.text,
      attachments,
    });
    return { ok: true };
  } catch (error) {
    return toResult(error);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/** Saves a PDF under Documents/<product>/Shared for attaching by hand. */
export async function saveSharePdf(
  attachment: EmailAttachment,
  app: App,
  productName: string
): Promise<string> {
  const dir = path.join(app.getPath('documents'), productName, 'Shared');
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${safeFileName(attachment.filename)}.pdf`);
  await saveHtmlAsPdf(
    attachment.html,
    filePath,
    app,
    attachment.width,
    attachment.height
  );
  return filePath;
}
