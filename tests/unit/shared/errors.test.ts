import { describe, expect, it, vi } from "vitest";
import { attempt, on, orFallback, rethrowAs } from "@shared/errors";

class NotFound extends Error {}
class Gone extends NotFound {}
class Mapped extends Error {}

describe("shared error helpers", () => {
  it("attempt returns the value or the error without throwing", async () => {
    expect(await attempt(async () => 42)).toEqual({ ok: true, value: 42 });
    const failure = new Error("boom");
    expect(await attempt(() => Promise.reject(failure))).toEqual({ ok: false, error: failure });
  });

  it("rethrowAs maps the first matching error type and passes the rest through", async () => {
    const rules = [on(Gone, (e) => new Mapped(`gone: ${e.message}`)), on(NotFound, () => new Mapped("missing"))];
    await expect(rethrowAs(() => Promise.reject(new Gone("x")), rules)).rejects.toThrow("gone: x");
    await expect(rethrowAs(() => Promise.reject(new NotFound("y")), rules)).rejects.toThrow("missing");
    const other = new TypeError("other");
    await expect(rethrowAs(() => Promise.reject(other), rules)).rejects.toBe(other);
    expect(await rethrowAs(() => "ok", rules)).toBe("ok");
  });

  it("orFallback reports the error and returns the fallback", async () => {
    const report = vi.fn();
    expect(await orFallback(() => Promise.reject(new Error("down")), null, report)).toBeNull();
    expect(report).toHaveBeenCalledOnce();
    expect(await orFallback(async () => [1], [], report)).toEqual([1]);
  });
});
