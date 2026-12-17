/**
 * Concurrent callers for one key share a single load, and the result is reused for `ttlMs`.
 * A failed load, or a value `keep` turns down, is not kept. Oldest keys are dropped past `maxKeys`.
 */
export class SharedRead<T> {
  private readonly done = new Map<string, { at: number; value: T }>();
  private readonly pending = new Map<string, Promise<T>>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxKeys = 200,
    private readonly keep: (value: T) => boolean = () => true,
  ) {}

  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.done.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return Promise.resolve(hit.value);
    let running = this.pending.get(key);
    if (!running) {
      running = load()
        .then((value) => {
          if (!this.keep(value)) return value;
          this.done.delete(key);
          this.done.set(key, { at: Date.now(), value });
          while (this.done.size > this.maxKeys) this.done.delete(this.done.keys().next().value!);
          return value;
        })
        .finally(() => this.pending.delete(key));
      this.pending.set(key, running);
    }
    return running;
  }

  /** Drops every key starting with `prefix`, e.g. a tenant after a write. */
  forget(prefix: string): void {
    for (const key of this.done.keys()) if (key.startsWith(prefix)) this.done.delete(key);
  }
}
