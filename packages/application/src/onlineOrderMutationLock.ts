export class OnlineOrderMutationLock {
  readonly #tails = new Map<string, Promise<void>>();

  async run<T>(requestId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(requestId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.#tails.set(requestId, tail);

    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#tails.get(requestId) === tail) {
        this.#tails.delete(requestId);
      }
    }
  }
}

export const onlineOrderMutationLock = new OnlineOrderMutationLock();

// Serialize the compare-and-write phase of inbox refreshes with authoritative
// cache mutations within each restaurant. Remote snapshot fetches stay outside
// this lock, so a delayed GET cannot block a worker's decision.
export const onlineOrderInboxProjectionLock = new OnlineOrderMutationLock();
