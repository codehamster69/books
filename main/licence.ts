import fs from 'fs-extra';
import path from 'path';
import {
  earliestTrialStart,
  getLicenceStatus,
  hashKey,
  importPublicKey,
  LicencePayload,
  LicenceStatus,
  CheckinRecord,
  normalizeKey,
  readOnlyReason,
  seatLimitMessage,
  seatProblem,
  verifyCheckin,
  verifyLicence,
  verifyTrial,
} from '../utils/licence';
import type { TrialStore } from './trialStores';

interface StoredLicence {
  key?: string;
  trialStartedAt?: string;
  /** Licence ids the key server said were withdrawn (signed answers). */
  revoked?: string[];
  /** The key server's latest signed answer for this key on this computer. */
  seat?: { token: string; nonce: string };
  /** Latest time this app has seen, so a clock turned back is noticed. */
  clock?: string;
  /** Used only where the computer's own id can't be read. */
  fallbackMachine?: string;
}

/** A verified check-in answer and what to store to re-check it later. */
interface ServerReply {
  answer: CheckinRecord;
  seat: { token: string; nonce: string };
}

export interface LicenceManagerOptions {
  /** Folder for licence.json, normally Electron's userData. */
  folder: string;
  /** base64url Ed25519 public key; empty turns licensing off. */
  publicKey: string;
  revokedIds?: readonly string[];
  now?: () => Date;
  /** Other places that remember the trial start; see trialStores.ts. */
  trialStores?: TrialStore[];
  /** Hashed machine id, for the online trial check. */
  machineId?: string;
  /** Asks the key server for this machine's signed trial record. */
  fetchTrialToken?: (machineId: string) => Promise<string | undefined>;
  /**
   * Asks the key server for a seat for this computer on the key (see
   * SEAT_DAYS) and returns its signed answer, which also says whether the
   * key has been withdrawn. Sends only the key's SHA-256, never the key.
   * Throws when the server can't be reached; undefined when it has no
   * answer (a key it doesn't know). Without it, keys need no seat.
   */
  checkIn?: (info: {
    keyHash: string;
    machineId: string;
    nonce: string;
  }) => Promise<string | undefined>;
}

/**
 * Holds this computer's licence in `<userData>/licence.json` and answers,
 * synchronously, whether the books may be changed right now. The key's
 * signature is checked once on load and on activation; the dates are checked
 * on every write, so a key that expires while the app is open takes effect
 * without a restart.
 */
export class LicenceManager {
  #options: LicenceManagerOptions;
  #stored: StoredLicence = {};
  #licence?: LicencePayload;
  #keyError?: string;
  #publicKey?: CryptoKey;
  #seat?: CheckinRecord;

  constructor(options: LicenceManagerOptions) {
    this.#options = options;
  }

  get enforced(): boolean {
    return !!this.#options.publicKey;
  }

  get #file() {
    return path.join(this.#options.folder, 'licence.json');
  }

  #now() {
    return this.#options.now?.() ?? new Date();
  }

  /** Now, but never earlier than a time this app has already seen. */
  #clockNow(): Date {
    const now = this.#now();
    const seen = Date.parse(this.#stored.clock ?? '');
    return !Number.isNaN(seen) && seen > now.getTime() ? new Date(seen) : now;
  }

  #rememberClock(): boolean {
    const now = this.#clockNow().toISOString();
    if (now === this.#stored.clock) {
      return false;
    }
    this.#stored.clock = now;
    return true;
  }

  get #machine(): string | undefined {
    return this.#options.machineId ?? this.#stored.fallbackMachine;
  }

  /** Keys need a seat only when there is a key server to give one. */
  get #seatsRequired(): boolean {
    return this.enforced && !!this.#options.checkIn;
  }

  async load(): Promise<void> {
    if (!this.enforced) {
      return;
    }
    this.#publicKey = await importPublicKey(this.#options.publicKey);
    // A licence.json that can't be written must not stop the check itself.
    const save = () => this.#save().catch(() => undefined);
    try {
      this.#stored = ((await fs.readJSON(this.#file)) as StoredLicence) ?? {};
    } catch {
      this.#stored = {};
    }
    const remembered = await Promise.all(
      (this.#options.trialStores ?? []).map((store) =>
        store.read().catch(() => undefined)
      )
    );
    await this.#setTrialStart([this.#stored.trialStartedAt, ...remembered]);
    if (!this.#options.machineId && !this.#stored.fallbackMachine) {
      this.#stored.fallbackMachine = crypto.randomUUID().replace(/-/g, '');
      await save();
    }
    if (this.#rememberClock()) {
      await save();
    }
    if (this.#stored.key) {
      try {
        this.#licence = await verifyLicence(this.#stored.key, this.#publicKey);
      } catch (error) {
        this.#keyError = (error as Error).message;
      }
    }
    if (this.#licence && this.#stored.seat && this.#machine) {
      this.#seat =
        (await verifyCheckin(
          this.#stored.seat.token,
          {
            id: this.#licence.id,
            machine: this.#machine,
            nonce: this.#stored.seat.nonce,
          },
          this.#publicKey
        )) ?? undefined;
    }
  }

  /**
   * Optional online check: the key server remembers when it first saw this
   * machine, so a wiped computer still gets only one trial. Offline or with
   * no server set up, the local records are used as they are.
   */
  async syncTrialOnline(): Promise<void> {
    const { machineId, fetchTrialToken } = this.#options;
    if (!this.enforced || !this.#publicKey || !machineId || !fetchTrialToken) {
      return;
    }
    let token: string | undefined;
    try {
      token = await fetchTrialToken(machineId);
    } catch {
      return;
    }
    const started = token
      ? await verifyTrial(token, machineId, this.#publicKey)
      : null;
    if (started) {
      await this.#setTrialStart([this.#stored.trialStartedAt, started]);
    }
  }

  /**
   * Asks the key server about `key` on this computer. Returns its signed,
   * verified answer, or null when it gave none; throws when unreachable.
   */
  async #askServer(
    key: string,
    licence: LicencePayload
  ): Promise<ServerReply | null> {
    const machineId = this.#machine;
    const { checkIn } = this.#options;
    if (!checkIn || !machineId || !this.#publicKey) {
      return null;
    }
    // A fresh random value the server must sign back: an old recorded
    // answer can't be replayed.
    const nonce = crypto.randomUUID();
    const token = await checkIn({
      keyHash: await hashKey(key),
      machineId,
      nonce,
    });
    const answer = token
      ? await verifyCheckin(
          token,
          { id: licence.id, machine: machineId, nonce },
          this.#publicKey
        )
      : null;
    return answer && token ? { answer, seat: { token, nonce } } : null;
  }

  /**
   * Checks in with the key server: renews this computer's seat (or learns
   * it was removed) and whether the key was withdrawn. A signed
   * "withdrawn" answer makes the key read-only; a later "not withdrawn"
   * (say, a settled refund dispute) restores it. Offline changes nothing
   * until the seat runs out after SEAT_DAYS.
   */
  async checkInOnline(): Promise<void> {
    const key = this.#stored.key;
    const licence = this.#licence;
    if (!this.enforced || !key || !licence) {
      return;
    }
    let reply: ServerReply | null;
    try {
      reply = await this.#askServer(key, licence);
    } catch {
      return;
    }
    if (!reply) {
      return;
    }
    this.#applyAnswer(licence, reply);
    this.#rememberClock();
    await this.#save();
  }

  #applyAnswer(licence: LicencePayload, reply: ServerReply) {
    const revoked = new Set(this.#stored.revoked ?? []);
    if (reply.answer.revoked) {
      revoked.add(licence.id);
    } else {
      revoked.delete(licence.id);
    }
    this.#stored.revoked = [...revoked];
    this.#stored.seat = reply.seat;
    this.#seat = reply.answer;
  }

  async #setTrialStart(candidates: (string | undefined | null)[]) {
    const start =
      earliestTrialStart(candidates, this.#now()) ?? this.#now().toISOString();
    const changed = start !== this.#stored.trialStartedAt;
    this.#stored.trialStartedAt = start;
    if (changed) {
      await this.#save().catch(() => undefined);
    }
    // Rewrite every store, so one that was cleared is restored.
    await Promise.all(
      (this.#options.trialStores ?? []).map((store) =>
        store.write(start).catch(() => undefined)
      )
    );
  }

  /**
   * Who is asking, for Ledra's online services such as the GSTIN lookup:
   * the key's SHA-256 (never the key) and this computer's id.
   */
  async serviceIdentity(): Promise<{ keyHash?: string; machineId?: string }> {
    const key = this.#stored.key;
    return {
      keyHash: key ? await hashKey(key) : undefined,
      machineId: this.#options.machineId,
    };
  }

  status(): LicenceStatus {
    if (!this.enforced) {
      return { state: 'unenforced', writable: true };
    }
    const now = this.#clockNow();
    return getLicenceStatus({
      now,
      seatProblem:
        this.#licence && this.#seatsRequired
          ? seatProblem(this.#seat, this.#licence.id, this.#machine, now)
          : undefined,
      trialStartedAt: this.#stored.trialStartedAt ?? now.toISOString(),
      licence: this.#licence,
      keyError: this.#keyError,
      revokedIds: [
        ...(this.#options.revokedIds ?? []),
        ...(this.#stored.revoked ?? []),
      ],
    });
  }

  /** Null when writes are allowed, otherwise the message to show. */
  writeDenial(): string | null {
    const status = this.status();
    return status.writable ? null : readOnlyReason(status);
  }

  /** Checks and stores a key; a bad key leaves the current one in place. */
  async activate(key: string): Promise<LicenceStatus> {
    if (!this.enforced || !this.#publicKey) {
      return this.status();
    }
    const normalized = normalizeKey(key);
    const licence = await verifyLicence(normalized, this.#publicKey);
    if (this.#options.revokedIds?.includes(licence.id)) {
      throw new Error('This licence key has been withdrawn.');
    }
    let reply: ServerReply | null = null;
    if (this.#seatsRequired) {
      // Activation is confirmed by the key server, which counts the
      // computers using the key.
      try {
        reply = await this.#askServer(normalized, licence);
      } catch {
        throw new Error(
          'Ledra could not reach the licence server to activate this key. Check the internet connection and try again.'
        );
      }
      if (!reply) {
        throw new Error(
          'This licence key could not be confirmed online. Contact Ledra support with your purchase email.'
        );
      }
      if (reply.answer.revoked) {
        throw new Error('This licence key has been withdrawn.');
      }
      if (reply.answer.active !== true) {
        throw new Error(seatLimitMessage(reply.answer));
      }
    }
    this.#licence = licence;
    this.#keyError = undefined;
    this.#stored.key = normalized;
    if (reply) {
      this.#applyAnswer(licence, reply);
    } else {
      delete this.#stored.seat;
      this.#seat = undefined;
    }
    this.#rememberClock();
    await this.#save();
    return this.status();
  }

  async remove(): Promise<LicenceStatus> {
    this.#licence = undefined;
    this.#keyError = undefined;
    this.#seat = undefined;
    delete this.#stored.key;
    delete this.#stored.seat;
    if (this.enforced) {
      await this.#save();
    }
    return this.status();
  }

  async #save() {
    await fs.ensureDir(this.#options.folder);
    await fs.writeJSON(this.#file, this.#stored, { spaces: 2 });
  }
}
