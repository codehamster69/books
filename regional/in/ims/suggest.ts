/**
 * What Ledra suggests for an IMS record. It never suggests rejecting, and a
 * suggestion is only a suggestion: nothing changes until the user asks.
 */
import { t } from 'fyo';
import type { ImsMatch } from './matchIms';
import type { ImsRecord } from './parseIms';

export interface ImsSuggestion {
  /** A: accept, P: keep pending; undefined: leave it and check */
  action?: 'A' | 'P';
  reason: string;
}

export function suggestIms(record: ImsRecord, match: ImsMatch): ImsSuggestion {
  if (match.status === 'Matched') {
    return { action: 'A', reason: t`It agrees with your purchase entry.` };
  }
  if (match.status === 'Replaced') {
    return {
      reason: t`The supplier has amended this document. Look at the amended one.`,
    };
  }
  let problem = t`It is not in your books.`;
  if (match.status === 'Mismatch') {
    problem = t`It differs from your purchase entry.`;
  } else if (match.status === 'Probable') {
    problem = t`It looks like a purchase entry with a different number.`;
  }
  if (record.pendingBlocked) {
    const advice = t`The portal does not allow keeping it pending, so check it with your supplier before you decide.`;
    return { reason: `${problem} ${advice}` };
  }
  const advice = t`Keep it pending until you have checked it.`;
  return { action: 'P', reason: `${problem} ${advice}` };
}
