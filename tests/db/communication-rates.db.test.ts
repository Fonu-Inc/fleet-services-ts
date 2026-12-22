import { beforeAll, describe, expect, it } from "vitest";
import { MikroCommunicationRatesRepository } from "../../apps/auth/src/mikro-communication-rates.repository";
import { dbEnabled, getConfig, getOrm, uniqueId } from "./helper";

const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!dbEnabled)("current communication rates on real Postgres", () => {
  let repo: MikroCommunicationRatesRepository;

  beforeAll(async () => {
    await getOrm();
    repo = new MikroCommunicationRatesRepository({ db: getConfig() } as never);
  });

  it("picks each channel's newest rate already in effect, never a future one", async () => {
    const rate = (channel: "sms" | "voice", rateKobo: number, at: number) =>
      repo.append({ id: uniqueId("rate"), channel, unit: "sms", rateKobo, enabled: true, description: "test", effectiveFrom: new Date(at).toISOString(), createdBy: null } as never);
    const now = Date.now();
    await rate("sms", 111, now - 1000);
    await rate("sms", 222, now - 500);
    await rate("sms", 999, now + DAY);
    await rate("voice", 333, now - 500);

    const current = await repo.findCurrent();

    expect(current.find((r) => r.channel === "sms")?.rateKobo).toBe(222);
    expect(current.find((r) => r.channel === "voice")?.rateKobo).toBe(333);
    for (const row of current) expect(row).toEqual(await repo.findEffective(row.channel, new Date()));
  });
});
