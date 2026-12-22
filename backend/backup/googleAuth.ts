/**
 * Signing in to Google from a desktop app: the browser opens, Google sends
 * the user back to a page this computer serves for a moment, with PKCE.
 * https://developers.google.com/identity/protocols/oauth2/native-app
 */
import { createHash, randomBytes } from 'crypto';
import { createServer } from 'http';
import { AddressInfo } from 'net';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export interface GoogleClient {
  id: string;
  /** Google gives desktop apps one too, but it is not confidential. */
  secret?: string;
}

/** The user removed Ledra's access, so only signing in again helps. */
export class SignInNeededError extends Error {
  constructor() {
    super('Google Drive needs you to sign in again.');
    this.name = 'SignInNeededError';
  }
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function requestToken(
  client: GoogleClient,
  values: Record<string, string>,
  fetcher: typeof fetch
): Promise<TokenResponse> {
  let response: Response;
  try {
    response = await fetcher(TOKEN_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: client.id,
        ...(client.secret && { client_secret: client.secret }),
        ...values,
      }).toString(),
    });
  } catch {
    throw new Error('Google cannot be reached. Check the internet.');
  }
  const body = (await response.json().catch(() => ({}))) as TokenResponse;
  if (body.error === 'invalid_grant') {
    throw new SignInNeededError();
  }
  if (!response.ok || !body.access_token) {
    throw new Error(
      `Google sign-in failed: ${
        body.error_description ?? body.error ?? response.status
      }`
    );
  }
  return body;
}

export interface SignInOptions {
  client: GoogleClient;
  openBrowser: (url: string) => Promise<void>;
  signal?: AbortSignal;
  timeout?: number;
  fetch?: typeof fetch;
}

/** Resolves to the refresh token that keeps this computer signed in. */
export async function signInToGoogle(options: SignInOptions): Promise<string> {
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(24).toString('base64url');
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let timer: NodeJS.Timeout | undefined;
  const cancelled = new Error('Google sign-in was cancelled.');
  try {
    const code = await new Promise<string>((resolve, reject) => {
      server.on('request', (request, response) => {
        const query = new URL(request.url ?? '/', redirect).searchParams;
        if (query.get('state') !== state) {
          response.writeHead(404).end();
          return;
        }
        const result = query.get('code');
        response
          .writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            Connection: 'close',
          })
          .end(
            `<!doctype html><title>Ledra</title><p style="font:18px system-ui;margin:20vh auto;text-align:center">${
              result
                ? 'Ledra is connected. You can close this page and go back to Ledra.'
                : 'Ledra was not connected. You can close this page.'
            }</p>`
          );
        if (result) {
          resolve(result);
        } else {
          reject(cancelled);
        }
      });
      timer = setTimeout(
        () => reject(new Error('Google sign-in took too long. Try again.')),
        options.timeout ?? 5 * 60_000
      );
      options.signal?.addEventListener('abort', () => reject(cancelled));

      const query = new URLSearchParams({
        client_id: options.client.id,
        redirect_uri: redirect,
        response_type: 'code',
        scope: DRIVE_SCOPE,
        state,
        code_challenge: createHash('sha256')
          .update(verifier)
          .digest('base64url'),
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent',
      });
      options.openBrowser(`${AUTH_URL}?${query.toString()}`).catch(reject);
    });

    const token = await requestToken(
      options.client,
      {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: redirect,
      },
      options.fetch ?? fetch
    );
    // Google lets the user untick the Drive permission on its page.
    if (!token.scope?.split(' ').includes(DRIVE_SCOPE)) {
      throw new Error(
        'Ledra needs the Google Drive permission to store backups. Sign in again and allow it.'
      );
    }
    if (!token.refresh_token) {
      throw new Error('Google did not keep this computer signed in.');
    }
    return token.refresh_token;
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

/** Gives out access tokens, asking Google for a new one when needed. */
export function accessTokens(
  client: GoogleClient,
  refreshToken: string,
  fetcher: typeof fetch = fetch
) {
  let token = '';
  let expires = 0;
  return async (renew = false) => {
    if (renew || Date.now() >= expires) {
      const body = await requestToken(
        client,
        { grant_type: 'refresh_token', refresh_token: refreshToken },
        fetcher
      );
      token = body.access_token!;
      expires = Date.now() + ((body.expires_in ?? 3600) - 60) * 1000;
    }
    return token;
  };
}
