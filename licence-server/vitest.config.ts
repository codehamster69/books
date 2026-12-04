import { generateKeyPairSync } from 'node:crypto';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// A throwaway signing key for the tests only.
const pair = generateKeyPairSync('ed25519');
const b64url = (b: Buffer) => b.toString('base64url');
const publicRaw = pair.publicKey
  .export({ format: 'der', type: 'spki' })
  .subarray(12);

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.test.toml' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            LICENCE_PRIVATE_KEY: b64url(
              pair.privateKey.export({ format: 'der', type: 'pkcs8' })
            ),
            LICENCE_PUBLIC_KEY: b64url(publicRaw),
            SESSION_SECRET: 'test-session-secret-0123456789abcdef',
            CASHFREE_APP_ID: 'test-app',
            CASHFREE_SECRET_KEY: 'test-cashfree-secret',
          },
        },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/setup.ts'],
    },
  };
});
