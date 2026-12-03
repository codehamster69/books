/**
 * The public half of the licence signing key, as base64url of the raw
 * 32-byte Ed25519 key. Generate the pair with
 * `node licence-server/scripts/generate-keypair.mjs` and paste the public key
 * here; the private key goes only into the key server's secrets.
 *
 * While this is empty, licensing is off and every build is fully usable.
 */
export const LICENCE_PUBLIC_KEY = '';

/**
 * Ids of keys withdrawn after a refund or chargeback. The list ships with
 * app updates; offline copies keep working until they update.
 */
export const REVOKED_LICENCE_IDS: readonly string[] = [];

/** Where the app's "Buy a licence" button points; empty hides the button. */
export const LICENCE_BUY_URL = '';

/**
 * The key server (licence-server/), e.g. https://ledra-licence.<you>.workers.dev.
 * Used only for the optional online trial check; empty skips it.
 */
export const LICENCE_SERVER_URL = '';
