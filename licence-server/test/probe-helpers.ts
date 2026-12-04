import { hmacHex } from '../src/crypto';
import { env } from './helpers';

/** Same hash the server stores for a sign-in code. */
export const codeHash = (email: string, code: string) =>
  hmacHex(`${email}:${code}`, env.SESSION_SECRET);
