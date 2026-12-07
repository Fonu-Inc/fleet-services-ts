import { describe, expect, it } from "vitest";
import { BREAKER_FAILURE_THRESHOLD, KycCircuitBreaker } from "@auth/kyc/application/circuit-breaker";

function clockAt(start = 1_000_000) {
  let now = start;
  return {
    clock: { now: () => now },
    advance(ms: number) {
      now += ms;
    },
  };
}

function openIt(breaker: KycCircuitBreaker): void {
  for (let i = 0; i < BREAKER_FAILURE_THRESHOLD; i += 1) breaker.failure("qoreid");
}

describe("KYC provider circuit breaker", () => {
  it("opens after five failures inside the window", () => {
    const { clock } = clockAt();
    const breaker = new KycCircuitBreaker(clock);

    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD - 1; i += 1) {
      expect(breaker.failure("qoreid")).toBeNull();
      expect(breaker.state("qoreid")).toBe("closed");
    }

    expect(breaker.failure("qoreid")).toBe("opened");
    expect(breaker.state("qoreid")).toBe("open");
    expect(breaker.allow("qoreid")).toBe(false);
  });

  it("forgets failures that fall outside the window", () => {
    const { clock, advance } = clockAt();
    const breaker = new KycCircuitBreaker(clock);

    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD - 1; i += 1) breaker.failure("qoreid");
    advance(61_000);

    expect(breaker.failure("qoreid")).toBeNull();
    expect(breaker.state("qoreid")).toBe("closed");
  });

  it("lets exactly one trial through after two minutes", () => {
    const { clock, advance } = clockAt();
    const breaker = new KycCircuitBreaker(clock);
    openIt(breaker);

    advance(119_000);
    expect(breaker.allow("qoreid")).toBe(false);

    advance(1_000);
    expect(breaker.state("qoreid")).toBe("half_open");
    expect(breaker.allow("qoreid")).toBe(true);
    // The trial is outstanding until it reports: nothing else gets through.
    expect(breaker.allow("qoreid")).toBe(false);
  });

  it("closes on a successful trial", () => {
    const { clock, advance } = clockAt();
    const breaker = new KycCircuitBreaker(clock);
    openIt(breaker);
    advance(120_000);

    expect(breaker.allow("qoreid")).toBe(true);
    expect(breaker.success("qoreid")).toBe("closed");
    expect(breaker.state("qoreid")).toBe("closed");
    expect(breaker.allow("qoreid")).toBe(true);
  });

  it("reopens on a failed trial without waiting for five more", () => {
    const { clock, advance } = clockAt();
    const breaker = new KycCircuitBreaker(clock);
    openIt(breaker);
    advance(120_000);

    expect(breaker.allow("qoreid")).toBe(true);
    expect(breaker.failure("qoreid")).toBe("opened");
    expect(breaker.state("qoreid")).toBe("open");
    expect(breaker.allow("qoreid")).toBe(false);
  });

  it("keeps one provider's failures away from another's state", () => {
    const { clock } = clockAt();
    const breaker = new KycCircuitBreaker(clock);
    openIt(breaker);

    expect(breaker.state("qoreid")).toBe("open");
    expect(breaker.state("dojah")).toBe("closed");
    expect(breaker.allow("dojah")).toBe(true);
  });

  it("does not report a close that was never open", () => {
    const { clock } = clockAt();
    const breaker = new KycCircuitBreaker(clock);

    expect(breaker.success("dojah")).toBeNull();
  });
});

describe("KYC provider circuit breaker window edges", () => {
  it("counts a failure 59.999s after the first one", () => {
    const { clock, advance } = clockAt();
    const breaker = new KycCircuitBreaker(clock);

    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD - 1; i += 1) {
      breaker.failure("qoreid");
    }
    advance(59_999);

    expect(breaker.failure("qoreid")).toBe("opened");
  });

  it("does not open when the oldest of five is exactly 60s old", () => {
    const { clock, advance } = clockAt();
    const breaker = new KycCircuitBreaker(clock);

    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD - 1; i += 1) {
      breaker.failure("qoreid");
    }
    advance(60_000);

    // Four stale failures, one new one: not five, so the breaker stays closed.
    expect(breaker.failure("qoreid")).toBeNull();
    expect(breaker.state("qoreid")).toBe("closed");
  });

  it("counts a success as clearing the failures it had", () => {
    const { clock } = clockAt();
    const breaker = new KycCircuitBreaker(clock);

    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD - 1; i += 1) {
      breaker.failure("qoreid");
    }
    expect(breaker.success("qoreid")).toBeNull();
    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD - 1; i += 1) {
      expect(breaker.failure("qoreid")).toBeNull();
    }

    expect(breaker.state("qoreid")).toBe("closed");
  });
});
