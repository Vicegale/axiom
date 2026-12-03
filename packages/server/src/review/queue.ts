/**
 * The review page's Claude Code queue (ADR 0009): one call at a time, separate from Steward's
 * wakes and the Desk summaries. The reading plan uses it now; R7's questions share it.
 */
export class ReviewCallQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private active = false;

  /** Runs `fn` after every call queued before it has finished (whether they succeeded or not). */
  run<T>(fn: () => Promise<T>): Promise<T> {
    this.waiting++;
    const result = this.tail.then(
      () => this.start(fn),
      () => this.start(fn),
    );
    this.tail = result.catch(() => {});
    return result;
  }

  private async start<T>(fn: () => Promise<T>): Promise<T> {
    this.waiting--;
    this.active = true;
    try {
      return await fn();
    } finally {
      this.active = false;
    }
  }

  /** Calls running or waiting. */
  get size(): number {
    return this.waiting + (this.active ? 1 : 0);
  }
}
