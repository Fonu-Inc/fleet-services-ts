import { describe, expect, it, vi } from "vitest";
import { SharedRead } from "../../../apps/fleet/src/utils/shared-read";

describe("SharedRead", () => {
  it("runs one load for concurrent callers and reuses it until it expires", async () => {
    vi.useFakeTimers();
    const cache = new SharedRead<number>(1000);
    const load = vi.fn(async () => 7);

    expect(await Promise.all([cache.get("k", load), cache.get("k", load)])).toEqual([7, 7]);
    expect(await cache.get("k", load)).toBe(7);
    expect(load).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1001);
    await cache.get("k", load);
    expect(load).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("does not keep a failed load", async () => {
    const cache = new SharedRead<number>(1000);
    await expect(cache.get("k", async () => { throw new Error("down"); })).rejects.toThrow("down");
    expect(await cache.get("k", async () => 3)).toBe(3);
  });

  it("serves but does not keep a value that keep turns down", async () => {
    const cache = new SharedRead<number>(60_000, undefined, (value) => value > 0);
    expect(await cache.get("k", async () => 0)).toBe(0);
    expect(await cache.get("k", async () => 5)).toBe(5);
    expect(await cache.get("k", async () => 9)).toBe(5);
  });

  it("forgets one tenant's keys", async () => {
    const cache = new SharedRead<number>(60_000);
    await cache.get("t1:a", async () => 1);
    await cache.get("t2:a", async () => 2);
    cache.forget("t1:");
    expect(await cache.get("t1:a", async () => 9)).toBe(9);
    expect(await cache.get("t2:a", async () => 9)).toBe(2);
  });
});
