/**
 * Recent writes to the open company, so other computers on the LAN (and the
 * host's own window) can refresh what they show. Only the latest entries are
 * kept: a reader that falls further behind is told to reload everything.
 */
export interface DbChange {
  seq: number;
  schemaName: string;
  /** Empty when many rows changed at once */
  name: string;
  client: string;
}

export interface ChangeBatch {
  seq: number;
  /** Without who made them: a client id is what signs a computer in. */
  changes: Omit<DbChange, 'client'>[];
  /** True when changes were dropped before the reader caught up */
  reload: boolean;
}

const KEEP = 2000;

export class ChangeFeed {
  #seq = 0;
  #first = 1;
  #changes: DbChange[] = [];
  #waiters = new Set<() => void>();
  #listeners = new Set<(change: DbChange) => void>();

  get seq() {
    return this.#seq;
  }

  push(schemaName: string, name: string, client: string) {
    const change = { seq: ++this.#seq, schemaName, name, client };
    this.#changes.push(change);
    if (this.#changes.length > KEEP) {
      this.#changes.splice(0, this.#changes.length - KEEP);
      this.#first = this.#changes[0].seq;
    }
    for (const listener of this.#listeners) {
      listener(change);
    }
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    waiters.forEach((wake) => wake());
  }

  /** Changes after `seq`, leaving out those made by `exceptClient`. */
  since(seq: number, exceptClient?: string): ChangeBatch {
    const reload = seq > this.#seq || seq + 1 < this.#first;
    return {
      seq: this.#seq,
      reload,
      changes: reload
        ? []
        : this.#changes
            .filter(
              (change) => change.seq > seq && change.client !== exceptClient
            )
            .map(({ seq, schemaName, name }) => ({ seq, schemaName, name })),
    };
  }

  /** Resolves when there is a change after `seq`, or after `timeoutMs`. */
  wait(seq: number, timeoutMs: number): Promise<void> {
    if (this.#seq !== seq) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.#waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, timeoutMs);
      this.#waiters.add(wake);
    });
  }

  onChange(listener: (change: DbChange) => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** A different company was opened: readers must reload. */
  reset() {
    this.#first = this.#seq + 1;
    this.#changes = [];
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    waiters.forEach((wake) => wake());
  }
}
