/**
 * Live e-invoicing with the business's own API access: the app sends each
 * invoice to the IRP and gets the IRN, acknowledgement and signed QR back
 * at once, instead of a file upload. Ledra holds no GSP account of its own;
 * the user brings one of these:
 *
 * - `adaequare`: Adaequare's "enriched" GSP API (plain JSON over HTTPS; the
 *   GSP handles NIC's encryption). Shape taken from ERPNext v13's
 *   integration (erpnext/regional/india/e_invoice/utils.py).
 * - `nic`: the IRP's own API, for taxpayers given direct API access, or a
 *   GSP that passes NIC's API through unchanged. The payload is encrypted:
 *   login with RSA (NIC's public key), then AES-256 with the session key.
 *
 * Nothing here touches Electron so it can be tested with a fake fetch.
 */
import crypto from 'crypto';

export type IrpProvider = 'adaequare' | 'nic';

export type IrpConfig = {
  provider: IrpProvider;
  sandbox: boolean;
  gstin: string;
  /** E-invoice portal API user (created on the portal under API registration) */
  username: string;
  password: string;
  /** Adaequare: GSP app id. NIC: client id. */
  clientId: string;
  /** Adaequare: GSP app secret. NIC: client secret. */
  clientSecret: string;
  /** NIC only: the IRP's public key (PEM) from the portal */
  publicKey?: string;
  /** NIC only: API base URL, when not the default for the chosen mode */
  baseUrl?: string;
};

/** Values the IRP returns for an invoice (IRN details). */
export type IrnDetails = {
  Irn: string;
  AckNo: string;
  AckDt: string;
  SignedInvoice?: string;
  SignedQRCode: string;
  Status?: string;
  EwbNo?: string;
  EwbDt?: string;
  EwbValidTill?: string;
};

export type EwbByIrnRequest = {
  Irn: string;
  Distance: number;
  /** "1" road, "2" rail, "3" air, "4" ship */
  TransMode?: string;
  TransId?: string;
  TransName?: string;
  /** dd/MM/yyyy */
  TransDocDt?: string;
  TransDocNo?: string;
  VehNo?: string;
  /** "R" regular, "O" over-dimensional cargo */
  VehType?: string;
};

export type EwbDetails = { EwbNo: string; EwbDt: string; EwbValidTill: string };

export type IrpResult<T> =
  | { ok: true; data: T; info?: string }
  | { ok: false; error: string; code?: string };

export type IrpAction =
  | { action: 'test' }
  | { action: 'generateIrn'; invoice: unknown }
  | { action: 'getIrn'; irn: string }
  | { action: 'cancelIrn'; irn: string; reason: string; remark: string }
  | { action: 'generateEwb'; details: EwbByIrnRequest };

export type Fetcher = typeof fetch;

export const ADAEQUARE_AUTH_URL =
  'https://gsp.adaequare.com/gsp/authenticate?grant_type=token';
export const ADAEQUARE_BASE = 'https://gsp.adaequare.com';
export const ADAEQUARE_SANDBOX_BASE = 'https://gsp.adaequare.com/test';
export const NIC_SANDBOX_BASE = 'https://einv-apisandbox.nic.in';
export const NIC_PRODUCTION_BASE = 'https://api.einvoice1.gst.gov.in';

/** IRP error codes worth handling, from the IRP's published error list. */
const DUPLICATE_IRN = '2150';

const TIMEOUT_MS = 30_000;

class IrpError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

async function request(
  fetcher: Fetcher,
  url: string,
  init: RequestInit
): Promise<{ status: number; body: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetcher(url, { ...init, signal: controller.signal });
    const raw = await response.text();
    let body: Record<string, unknown> = {};
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      body = { message: raw.slice(0, 300) };
    }
    return { status: response.status, body };
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    throw new IrpError(
      aborted
        ? 'The e-invoice server did not answer in 30 seconds. Try again.'
        : `Could not reach the e-invoice server: ${
            error instanceof Error ? error.message : String(error)
          }`
    );
  } finally {
    clearTimeout(timer);
  }
}

const requestId = () => crypto.randomBytes(12).toString('hex');

/** Turns "2174 : msg one, 3095 : msg two" style text into readable lines. */
export function formatIrpMessage(message: unknown): {
  text: string;
  codes: string[];
} {
  const text = typeof message === 'string' ? message : JSON.stringify(message);
  const codes = [...text.matchAll(/(?:^|,\s*)(\d{4})\s*:/g)].map((m) => m[1]);
  return { text: text || 'The e-invoice server refused the request', codes };
}

export interface IrpClient {
  /** Logs in, to check the settings. */
  authenticate(): Promise<void>;
  generateIrn(invoice: unknown): Promise<IrpResult<IrnDetails>>;
  getIrn(irn: string): Promise<IrpResult<IrnDetails>>;
  cancelIrn(
    irn: string,
    reason: string,
    remark: string
  ): Promise<IrpResult<{ Irn: string; CancelDate: string }>>;
  generateEwb(details: EwbByIrnRequest): Promise<IrpResult<EwbDetails>>;
}

function fail<T>(error: unknown): IrpResult<T> {
  if (error instanceof IrpError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
}

/* ------------------------------------------------------------------ */
/* Adaequare enriched API                                              */
/* ------------------------------------------------------------------ */

type Token = { value: string; expiresAt: number };

export class AdaequareClient implements IrpClient {
  private token?: Token;
  private base: string;

  constructor(
    private config: IrpConfig,
    private fetcher: Fetcher = fetch,
    private now: () => number = Date.now
  ) {
    this.base = config.sandbox ? ADAEQUARE_SANDBOX_BASE : ADAEQUARE_BASE;
  }

  private async getToken(force = false) {
    // Refresh a little before expiry, as the token can lapse mid-request.
    if (!force && this.token && this.token.expiresAt - this.now() > 150_000) {
      return this.token.value;
    }
    const { status, body } = await request(this.fetcher, ADAEQUARE_AUTH_URL, {
      method: 'POST',
      headers: {
        gspappid: this.config.clientId,
        gspappsecret: this.config.clientSecret,
      },
    });
    const accessToken = body.access_token;
    if (status >= 400 || typeof accessToken !== 'string') {
      throw new IrpError(
        `GSP login failed (${status}): ${
          String(
            body.error_description ?? body.message ?? body.error ?? ''
          ).trim() || 'check the GSP app id and secret'
        }`
      );
    }
    const tokenType = String(body.token_type ?? 'Bearer');
    const seconds = Number(body.expires_in) || 3600;
    this.token = {
      value: `${tokenType} ${accessToken}`,
      expiresAt: this.now() + seconds * 1000,
    };
    return this.token.value;
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    data?: unknown,
    retried = false
  ): Promise<{
    success: boolean;
    message: string;
    result: unknown;
    info: unknown;
  }> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      user_name: this.config.username,
      password: this.config.password,
      gstin: this.config.gstin,
      authorization: await this.getToken(retried),
      requestid: requestId(),
    };
    const { status, body } = await request(this.fetcher, this.base + path, {
      method,
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if ((status === 401 || status === 403) && !retried) {
      return this.call(method, path, data, true);
    }
    if (status >= 500) {
      throw new IrpError(`The GSP server had an error (${status}). Try again.`);
    }
    return {
      success: body.success === true || body.success === 'true',
      message: typeof body.message === 'string' ? body.message : '',
      result: body.result,
      info: body.info,
    };
  }

  private failure<T>(message: string): IrpResult<T> {
    const { text, codes } = formatIrpMessage(message);
    return { ok: false, error: text, code: codes[0] };
  }

  async authenticate() {
    await this.getToken(true);
  }

  async generateIrn(invoice: unknown): Promise<IrpResult<IrnDetails>> {
    try {
      const res = await this.call('POST', '/enriched/ei/api/invoice', invoice);
      if (res.success) {
        return { ok: true, data: res.result as IrnDetails };
      }
      // Already registered earlier (a lost reply, or a second computer):
      // the IRP tells us the IRN, and we fetch its details instead.
      if (res.message.includes(DUPLICATE_IRN)) {
        const irn = findDuplicateIrn(res.result);
        if (irn) {
          const found = await this.getIrn(irn);
          if (found.ok) {
            return {
              ...found,
              info: 'IRN was already generated; details fetched',
            };
          }
        }
      }
      return this.failure(res.message);
    } catch (error) {
      return fail(error);
    }
  }

  async getIrn(irn: string): Promise<IrpResult<IrnDetails>> {
    try {
      const res = await this.call(
        'GET',
        `/enriched/ei/api/invoice/irn?irn=${encodeURIComponent(irn)}`
      );
      return res.success
        ? { ok: true, data: res.result as IrnDetails }
        : this.failure(res.message);
    } catch (error) {
      return fail(error);
    }
  }

  async cancelIrn(irn: string, reason: string, remark: string) {
    try {
      const res = await this.call('POST', '/enriched/ei/api/invoice/cancel', {
        Irn: irn,
        Cnlrsn: reason,
        Cnlrem: remark,
      });
      // 9999: "Invoice is not active", i.e. already cancelled.
      if (res.success || res.message.includes('9999')) {
        const result = (res.result ?? {}) as { CancelDate?: string };
        return {
          ok: true as const,
          data: { Irn: irn, CancelDate: String(result.CancelDate ?? '') },
        };
      }
      return this.failure<{ Irn: string; CancelDate: string }>(res.message);
    } catch (error) {
      return fail<{ Irn: string; CancelDate: string }>(error);
    }
  }

  async generateEwb(details: EwbByIrnRequest): Promise<IrpResult<EwbDetails>> {
    try {
      // Adaequare names the transport document fields TrnDocDt / TrnDocNo.
      const { TransDocDt, TransDocNo, ...rest } = details;
      const res = await this.call('POST', '/enriched/ei/api/ewaybill', {
        ...rest,
        TrnDocDt: TransDocDt,
        TrnDocNo: TransDocNo,
      });
      return res.success
        ? { ok: true, data: res.result as EwbDetails }
        : this.failure(res.message);
    } catch (error) {
      return fail(error);
    }
  }
}

/** The IRN the IRP reports for a duplicate, from its info details. */
export function findDuplicateIrn(info: unknown): string {
  const list = Array.isArray(info) ? info : info ? [info] : [];
  for (const item of list) {
    const desc = (item as { Desc?: unknown })?.Desc;
    const parsed =
      typeof desc === 'string'
        ? (() => {
            try {
              return JSON.parse(desc) as unknown;
            } catch {
              return null;
            }
          })()
        : desc;
    const irn = (parsed as { Irn?: unknown })?.Irn;
    if (typeof irn === 'string' && irn) {
      return irn;
    }
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* NIC IRP direct API (encrypted)                                      */
/* ------------------------------------------------------------------ */

export function aesEncrypt(plain: Buffer | string, key: Buffer) {
  const cipher = crypto.createCipheriv('aes-256-ecb', key, null);
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString(
    'base64'
  );
}

export function aesDecrypt(base64: string, key: Buffer) {
  const decipher = crypto.createDecipheriv('aes-256-ecb', key, null);
  return Buffer.concat([
    decipher.update(Buffer.from(base64, 'base64')),
    decipher.final(),
  ]);
}

type NicSession = { authToken: string; sek: Buffer; expiresAt: number };

export class NicClient implements IrpClient {
  private session?: NicSession;
  private base: string;

  constructor(
    private config: IrpConfig,
    private fetcher: Fetcher = fetch,
    private now: () => number = Date.now
  ) {
    this.base = (
      config.baseUrl?.trim() ||
      (config.sandbox ? NIC_SANDBOX_BASE : NIC_PRODUCTION_BASE)
    ).replace(/\/+$/, '');
  }

  private baseHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      Gstin: this.config.gstin,
      user_name: this.config.username,
    };
  }

  private async login(force = false): Promise<NicSession> {
    if (
      !force &&
      this.session &&
      this.session.expiresAt - this.now() > 600_000
    ) {
      return this.session;
    }
    if (!this.config.publicKey?.includes('PUBLIC KEY')) {
      throw new IrpError(
        'Paste the e-invoice public key (PEM file from the portal) in Settings.'
      );
    }
    const appKey = crypto.randomBytes(32);
    const payload = JSON.stringify({
      UserName: this.config.username,
      Password: this.config.password,
      AppKey: appKey.toString('base64'),
      ForceRefreshAccessToken: force,
    });
    // v1.04: the JSON is Base64-encoded, then RSA-encrypted with the IRP key.
    const encrypted = crypto.publicEncrypt(
      {
        key: this.config.publicKey,
        padding: crypto.constants.RSA_PKCS1_PADDING,
      },
      Buffer.from(Buffer.from(payload).toString('base64'))
    );
    const { status, body } = await request(
      this.fetcher,
      `${this.base}/eivital/v1.04/auth`,
      {
        method: 'POST',
        headers: this.baseHeaders(),
        body: JSON.stringify({ Data: encrypted.toString('base64') }),
      }
    );
    const data = body.Data as Record<string, unknown> | undefined;
    if (String(body.Status) !== '1' || !data?.AuthToken || !data.Sek) {
      throw new IrpError(
        `E-invoice login failed${status >= 400 ? ` (${status})` : ''}: ${
          nicErrors(body).text ||
          'check the API user, password, client id and secret'
        }`,
        nicErrors(body).codes[0]
      );
    }
    const expiry = Date.parse(
      String(data.TokenExpiry).replace(' ', 'T') + '+05:30'
    );
    this.session = {
      authToken: String(data.AuthToken),
      sek: aesDecrypt(String(data.Sek), appKey),
      expiresAt: Number.isNaN(expiry) ? this.now() + 3_600_000 : expiry,
    };
    return this.session;
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    data?: unknown
  ): Promise<
    | { ok: true; data: T; info: unknown }
    | { ok: false; body: Record<string, unknown> }
  > {
    const session = await this.login();
    const headers = { ...this.baseHeaders(), AuthToken: session.authToken };
    const { status, body } = await request(this.fetcher, this.base + path, {
      method,
      headers,
      body:
        data === undefined
          ? undefined
          : JSON.stringify({
              Data: aesEncrypt(JSON.stringify(data), session.sek),
            }),
    });
    if (status >= 500) {
      throw new IrpError(
        `The e-invoice server had an error (${status}). Try again.`
      );
    }
    if (String(body.Status) === '1' && typeof body.Data === 'string') {
      const decrypted = aesDecrypt(body.Data, session.sek).toString('utf8');
      return {
        ok: true,
        data: JSON.parse(decrypted) as T,
        info: body.InfoDtls,
      };
    }
    // A token the IRP no longer accepts: log in again next time.
    if (nicErrors(body).codes.some((code) => code === '1005')) {
      this.session = undefined;
    }
    return { ok: false, body };
  }

  async authenticate() {
    await this.login(true);
  }

  async generateIrn(invoice: unknown): Promise<IrpResult<IrnDetails>> {
    try {
      const res = await this.call<IrnDetails>(
        'POST',
        '/eicore/v1.03/Invoice',
        invoice
      );
      if (res.ok) {
        return { ok: true, data: res.data };
      }
      const errors = nicErrors(res.body);
      if (errors.codes.includes(DUPLICATE_IRN)) {
        const irn = findDuplicateIrn(res.body.InfoDtls);
        if (irn) {
          const found = await this.getIrn(irn);
          if (found.ok) {
            return {
              ...found,
              info: 'IRN was already generated; details fetched',
            };
          }
        }
      }
      return { ok: false, error: errors.text, code: errors.codes[0] };
    } catch (error) {
      return fail(error);
    }
  }

  async getIrn(irn: string): Promise<IrpResult<IrnDetails>> {
    try {
      const res = await this.call<IrnDetails>(
        'GET',
        `/eicore/v1.03/Invoice/irn/${encodeURIComponent(irn)}`
      );
      if (res.ok) {
        return { ok: true, data: res.data };
      }
      const errors = nicErrors(res.body);
      return { ok: false, error: errors.text, code: errors.codes[0] };
    } catch (error) {
      return fail(error);
    }
  }

  async cancelIrn(irn: string, reason: string, remark: string) {
    type Cancelled = { Irn: string; CancelDate: string };
    try {
      const res = await this.call<Cancelled>(
        'POST',
        '/eicore/v1.03/Invoice/Cancel',
        {
          Irn: irn,
          CnlRsn: reason,
          CnlRem: remark,
        }
      );
      if (res.ok) {
        return { ok: true as const, data: res.data };
      }
      const errors = nicErrors(res.body);
      return { ok: false as const, error: errors.text, code: errors.codes[0] };
    } catch (error) {
      return fail<Cancelled>(error);
    }
  }

  async generateEwb(details: EwbByIrnRequest): Promise<IrpResult<EwbDetails>> {
    try {
      const res = await this.call<EwbDetails>(
        'POST',
        '/eiewb/v1.03/ewaybill',
        details
      );
      if (res.ok) {
        return { ok: true, data: res.data };
      }
      const errors = nicErrors(res.body);
      return { ok: false, error: errors.text, code: errors.codes[0] };
    } catch (error) {
      return fail(error);
    }
  }
}

/**
 * Error text and codes from a NIC response. ErrorDetails is a list; NIC's
 * API documentation describes it as a Base64 string of that list, so both
 * are read.
 */
export function nicErrors(body: Record<string, unknown>) {
  let raw: unknown = body.ErrorDetails;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      raw = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    } catch {
      raw = [{ ErrorMessage: raw }];
    }
  }
  const details = Array.isArray(raw) ? raw : [];
  const codes: string[] = [];
  const lines: string[] = [];
  for (const item of details as Record<string, unknown>[]) {
    const code = String(item?.ErrorCode ?? '').trim();
    if (code) codes.push(code);
    lines.push(
      [code, String(item?.ErrorMessage ?? '').trim()].filter(Boolean).join(': ')
    );
  }
  return { text: lines.join('; '), codes };
}

export function createIrpClient(
  config: IrpConfig,
  fetcher: Fetcher = fetch
): IrpClient {
  return config.provider === 'nic'
    ? new NicClient(config, fetcher)
    : new AdaequareClient(config, fetcher);
}
