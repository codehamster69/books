/**
 * Pure helpers for sending documents by email and WhatsApp: message
 * templates, phone and email checks, and the WhatsApp click-to-chat link.
 * WhatsApp has no free API for sending files, so Ledra opens a chat with the
 * message filled in and saves the PDF for the user to attach.
 */

export type ShareVars = Record<string, string | undefined>;

export const defaultEmailSubject = '{{docType}} {{docName}} from {{company}}';

export const defaultEmailBody = `Dear {{party}},

Please find attached {{docType}} {{docName}} dated {{date}} for {{amount}}.{{dueLine}}

Regards,
{{company}}`;

export const defaultWhatsAppText = `Dear {{party}}, here is {{docType}} {{docName}} dated {{date}} for {{amount}}.{{dueLine}}
- {{company}}`;

/** Replaces {{name}} placeholders; unknown ones become empty. */
export function fillTemplate(template: string, vars: ShareVars): string {
  return template
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => vars[key] ?? '')
    .replace(/[ \t]+\n/g, '\n');
}

/**
 * Digits for wa.me: country code and number, no "+" or spaces. A 10-digit
 * number (with or without a leading 0) is taken as Indian. Returns '' when
 * the number is too short to be real.
 */
export function normalizeWhatsAppNumber(
  phone: string | undefined,
  defaultCountryCode = '91'
): string {
  if (!phone) {
    return '';
  }

  const trimmed = phone.trim();
  let digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('00')) {
    digits = digits.slice(2);
  } else if (!trimmed.startsWith('+')) {
    digits = digits.replace(/^0+/, '');
    if (digits.length === 10) {
      digits = defaultCountryCode + digits;
    }
  }

  return digits.length >= 10 && digits.length <= 15 ? digits : '';
}

/** Click-to-chat link; with no number WhatsApp asks whom to send it to. */
export function getWhatsAppUrl(phone: string, text: string): string {
  const number = normalizeWhatsAppNumber(phone);
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;

/** Splits "a@x.com, b@y.in; c@z.org" into addresses; null if any is bad. */
export function parseEmailList(value: string | undefined): string[] | null {
  const list = (value ?? '')
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);

  return list.every((e) => EMAIL.test(e)) ? list : null;
}

export type SmtpPreset = {
  label: string;
  host: string;
  port: number;
  secure: boolean;
  hint: string;
};

export const smtpPresets: SmtpPreset[] = [
  {
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    hint: 'Use a Google App Password (Google Account > Security > App passwords), not your normal password.',
  },
  {
    label: 'Outlook / Microsoft 365',
    host: 'smtp.office365.com',
    port: 587,
    secure: false,
    hint: 'SMTP sending must be allowed for the mailbox in Microsoft 365.',
  },
  {
    label: 'Zoho Mail (India)',
    host: 'smtp.zoho.in',
    port: 465,
    secure: true,
    hint: 'Use a Zoho app-specific password if two-factor sign-in is on.',
  },
];

/** A file name safe on Windows, macOS and Linux. */
export function safeFileName(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|\x00-\x1F]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'document'
  );
}
