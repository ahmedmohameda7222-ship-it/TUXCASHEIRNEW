type CrossContextLock = <Result>(work: () => Promise<Result>) => Promise<Result>;

export class ApplicationCommandCoordinator {
  constructor(private readonly crossContextLock?: CrossContextLock) {}
  #tail: Promise<void> = Promise.resolve();

  async runExclusive<Result>(work: () => Promise<Result>): Promise<Result> {
    const previous = this.#tail;
    let release = (): void => undefined;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await (this.crossContextLock ? this.crossContextLock(work) : work());
    } finally {
      release();
    }
  }
}
