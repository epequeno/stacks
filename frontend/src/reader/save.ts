export interface ReadingSnapshot {
  page: number;
  offset: number;
  zoom: number | null;
}

let pendingStateWrites: Promise<void> = Promise.resolve();

export function trackPendingStateWrite(promise: Promise<void>): Promise<void> {
  pendingStateWrites = promise.then(
    () => undefined,
    () => undefined,
  );
  return promise;
}

export function waitForPendingStateWrites(): Promise<void> {
  return pendingStateWrites;
}

/**
 * Serializes persistence of reading state and tracks revisions so a slow older
 * write can never mark newer changes clean. Before activation, updates are
 * ignored so loading defaults are never written. P7 temporary visits can use
 * deactivate() to disable persistence.
 */
export class ReadingStateSaver {
  private active = false;
  private snapshot: ReadingSnapshot | null = null;
  private revision = 0;
  private savedRevision = 0;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly write: (state: ReadingSnapshot) => Promise<void>,
  ) {}

  activate(initial: ReadingSnapshot): void {
    this.active = true;
    this.snapshot = { ...initial };
    this.revision = 0;
    this.savedRevision = 0;
  }

  deactivate(): void {
    this.active = false;
  }

  update(patch: Partial<ReadingSnapshot>): void {
    if (!this.active || !this.snapshot) return;
    const next = { ...this.snapshot, ...patch };
    if (
      next.page === this.snapshot.page &&
      next.offset === this.snapshot.offset &&
      next.zoom === this.snapshot.zoom
    ) {
      return;
    }
    this.snapshot = next;
    this.revision++;
  }

  hasPending(): boolean {
    return (
      this.active &&
      this.snapshot != null &&
      this.revision > this.savedRevision
    );
  }

  flush(): Promise<void> {
    if (!this.active || !this.snapshot || !this.hasPending()) {
      return Promise.resolve();
    }
    if (this.inFlight) {
      return trackPendingStateWrite(this.inFlight.then(() => this.flush()));
    }
    const sentRevision = this.revision;
    const snapshot = { ...this.snapshot };
    this.inFlight = trackPendingStateWrite(
      this.write(snapshot)
        .then(() => {
          this.savedRevision = Math.max(this.savedRevision, sentRevision);
        })
        .catch(() => {
          // Leave savedRevision untouched so the next trigger retries.
        })
        .finally(() => {
          this.inFlight = null;
        }),
    );
    return this.inFlight;
  }
}
