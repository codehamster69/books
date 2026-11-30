import fetch from 'node-fetch';
import { Creds } from 'utils/types';
import { rendererLog } from './helpers';
import type { Main } from 'main';

/**
 * Error reporting and telemetry are OFF by default. They only become active
 * when the app is explicitly built with opt-in URLs, which esbuild inlines at
 * build time (see getMainProcessCommonConfig in build/scripts/helpers.mjs):
 *
 * - OPENLEDGER_ERROR_LOG_URL
 * - OPENLEDGER_TELEMETRY_URL
 * - OPENLEDGER_LOG_TOKEN (optional, sent as the Authorization header)
 *
 * Official builds set none of these, so no network call is ever made.
 */
const ERROR_LOG_URL = process.env.OPENLEDGER_ERROR_LOG_URL ?? '';
const TELEMETRY_URL = process.env.OPENLEDGER_TELEMETRY_URL ?? '';
const LOG_TOKEN = process.env.OPENLEDGER_LOG_TOKEN ?? '';

export function getUrlAndTokenString(): Creds {
  return {
    errorLogUrl: ERROR_LOG_URL ? encodeURI(ERROR_LOG_URL) : '',
    telemetryUrl: TELEMETRY_URL ? encodeURI(TELEMETRY_URL) : '',
    tokenString: LOG_TOKEN,
  };
}

export async function sendError(body: string, main: Main) {
  const { errorLogUrl, tokenString } = getUrlAndTokenString();
  if (!errorLogUrl) {
    return;
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (tokenString) {
    headers.Authorization = tokenString;
  }

  await fetch(errorLogUrl, { method: 'POST', headers, body }).catch((err) => {
    rendererLog(main, err);
  });
}
