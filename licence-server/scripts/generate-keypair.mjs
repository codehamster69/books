#!/usr/bin/env node
/**
 * Makes the Ed25519 key pair that signs Ledra licence keys. Run once:
 *
 *   node licence-server/scripts/generate-keypair.mjs ~/ledra-licence-private.key
 *
 * The private key is written only to that file (mode 600). Keep a backup
 * offline: if it is lost, already-sold keys keep working but no new ones can
 * be issued for builds that embed this public key. Never commit it.
 */
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

const out = process.argv[2];
if (!out) {
  console.error('Usage: node generate-keypair.mjs <private-key-file>');
  process.exit(1);
}
if (existsSync(out)) {
  console.error(`${out} already exists; refusing to overwrite a signing key.`);
  process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
const raw = publicKey.export({ format: 'jwk' }).x; // base64url, 32 bytes

writeFileSync(out, pkcs8.toString('base64url') + '\n', { mode: 0o600 });
console.log(`Private key written to ${out}`);
console.log(
  '\nPublic key (paste into utils/licence/keys.ts and the server secret LICENCE_PUBLIC_KEY):'
);
console.log(raw);
