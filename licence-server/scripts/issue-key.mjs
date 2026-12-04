#!/usr/bin/env node
/**
 * Issues a key by hand: cash or bank-transfer sales, CA partners, free keys.
 *
 *   node licence-server/scripts/issue-key.mjs ~/ledra-licence-private.key \
 *     --name "Sharma Traders" --email owner@example.com \
 *     --plan "Standard (1 year)" --expires 2027-12-31 [--id manual-0001]
 *
 * Leave out --expires for a key with no end date.
 */
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    email: { type: 'string', default: '' },
    plan: { type: 'string', default: 'Standard' },
    expires: { type: 'string' },
    id: { type: 'string' },
  },
});

if (!positionals[0] || !values.name) {
  console.error(
    'Usage: issue-key.mjs <private-key-file> --name ... [--email ...] [--plan ...] [--expires YYYY-MM-DD] [--id ...]'
  );
  process.exit(1);
}
if (values.expires && !/^\d{4}-\d{2}-\d{2}$/.test(values.expires)) {
  console.error('--expires must be YYYY-MM-DD');
  process.exit(1);
}

const privateKey = createPrivateKey({
  key: Buffer.from(readFileSync(positionals[0], 'utf8').trim(), 'base64url'),
  format: 'der',
  type: 'pkcs8',
});

// Field order matches utils/licence signLicence; any order verifies.
const payload = {
  v: 1,
  id: values.id ?? `manual-${randomUUID()}`,
  name: values.name,
  email: values.email,
  plan: values.plan,
  issued: new Date().toISOString().slice(0, 10),
  expires: values.expires ?? null,
};
const body = `LEDRA1.${Buffer.from(JSON.stringify(payload)).toString(
  'base64url'
)}`;
const signature = sign(null, Buffer.from(body), privateKey).toString(
  'base64url'
);
console.log(`${body}.${signature}`);
