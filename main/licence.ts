import fs from 'fs-extra';
import path from 'path';
import {
  earliestTrialStart,
  getLicenceStatus,
  hashKey,
  importPublicKey,
  LicencePayload,
  LicenceStatus,
  normalizeKey,
  readOnlyReason,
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
   * Tells the key server which computer uses the key (shown in the
   * customer's account) and returns its signed answer on whether the key
   * has been withdrawn. Sends only the key's SHA-256, never the key.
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

  async load(): Promise<void> {
    if (!this.enforced) {
      return;
    }
    this.#publicKey = await importPublicKey(this.#options.publicKey);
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
    if (this.#stored.key) {
      try {
        this.#licence = await verifyLicence(this.#stored.key, this.#publicKey);
      } catch (error) {
        this.#keyError = (error as Error).message;
      }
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
   * Optional online check-in. A signed "withdrawn" answer makes the key
   * read-only like an expired one; a later "not withdrawn" (say, a refund
   * dispute that was settled) restores it. Offline changes nothing.
   */
  async checkInOnline(): Promise<void> {
    const { machineId, checkIn } = this.#options;
    const key = this.#stored.key;
    const licence = this.#licence;
    if (
      !this.enforced ||
      !this.#publicKey ||
      !machineId ||
      !checkIn ||
      !key ||
      !licence
    ) {
      return;
    }
    // A fresh random value the server must sign back: an old recorded
    // answer can't be replayed to undo a withdrawal.
    const nonce = crypto.randomUUID();
    let token: string | undefined;
    try {
      token = await checkIn({ keyHash: await hashKey(key), machineId, nonce });
    } catch {
      return;
    }
    const answer = token
      ? await verifyCheckin(
          token,
          { id: licence.id, machine: machineId, nonce },
          this.#publicKey
        )
      : null;
    if (!answer) {
      return;
    }
    const revoked = new Set(this.#stored.revoked ?? []);
    const had = revoked.has(licence.id);
    if (answer.revoked === had) {
      return;
    }
    if (answer.revoked) {
      revoked.add(licence.id);
    } else {
      revoked.delete(licence.id);
    }
    this.#stored.revoked = [...revoked];
    await this.#save();
  }

  async #setTrialStart(candidates: (string | undefined | null)[]) {
    const start =
      earliestTrialStart(candidates, this.#now()) ?? this.#now().toISOString();
    const changed = start !== this.#stored.trialStartedAt;
    this.#stored.trialStartedAt = start;
    if (changed) {
      await this.#save();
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
    return getLicenceStatus({
      now: this.#now(),
      trialStartedAt: this.#stored.trialStartedAt ?? this.#now().toISOString(),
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
    this.#licence = licence;
    this.#keyError = undefined;
    this.#stored.key = normalized;
    await this.#save();
    return this.status();
  }

  async remove(): Promise<LicenceStatus> {
    this.#licence = undefined;
    this.#keyError = undefined;
    delete this.#stored.key;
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
