/**
 * The public half of the licence signing key, as base64url of the raw
 * 32-byte Ed25519 key. Generate the pair with
 * `node licence-server/scripts/generate-keypair.mjs` and paste the public key
 * here; the private key goes only into the key server's secrets.
 *
 * While this is empty, licensing is off and every build is fully usable.
 */
export const LICENCE_PUBLIC_KEY = 'ao1aSg6gnqyEPoBv4gSU_FITZOoqqQ72KvrtOS-G2Tk';

/**
 * Ids of keys withdrawn after a refund or chargeback. The list ships with
 * app updates; offline copies keep working until they update.
 */
export const REVOKED_LICENCE_IDS: readonly string[] = [];

/** Where the app's "Buy a licence" button points; empty hides the button. */
export const LICENCE_BUY_URL = 'https://ledra.hokora.xyz/buy';

/**
 * The licence server (licence-server/, served by the website). Used for the
 * online trial and for activating keys: with it set, a key works on a
 * computer only after the server gives that computer a seat (see SEAT_DAYS
 * in index.ts). Empty skips both.
 */
export const LICENCE_SERVER_URL = 'https://ledra.hokora.xyz';
