/**
 * The licence key format shared with the desktop app (utils/licence).
 *
 * That folder sits outside any ES-module package, so on Vercel it is
 * compiled to CommonJS and Node hands its exports over as `default`.
 * Reading them through here works the same in tests, locally and there.
 */
import * as shared from '../../utils/licence/index.js';

const lib = ((shared as { default?: typeof shared }).default ??
  shared) as typeof shared;

export const { addDays, hashKey, signCheckin, signLicence, signTrial } = lib;
export type { LicencePayload } from '../../utils/licence/index.js';
