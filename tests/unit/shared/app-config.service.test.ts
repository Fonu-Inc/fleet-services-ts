import { describe, expect, it } from "vitest";
import type { ConfigService } from "@nestjs/config";
import { AppConfigService } from "@shared/config";

function makeConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: (key: string, def?: unknown) => (key in values ? values[key] : def),
  } as unknown as ConfigService;
}

describe("AppConfigService.validateSecrets", () => {
  it("throws in production when JWT_SECRET is a placeholder", () => {
    expect(
      () =>
        new AppConfigService(
          makeConfig({
            NODE_ENV: "production",
            JWT_SECRET: "replace-me",
            POSTGRES_PASSWORD: "a-strong-db-password",
          }),
        ),
    ).toThrow(/JWT_SECRET/);
  });

  it("throws in production when POSTGRES_PASSWORD is the default placeholder", () => {
    expect(
      () =>
        new AppConfigService(
          makeConfig({
            NODE_ENV: "production",
            JWT_SECRET: "a-real-strong-secret-value",
            POSTGRES_PASSWORD: "truckmoov",
          }),
        ),
    ).toThrow(/POSTGRES_PASSWORD/);
  });

  it("throws in production when a required secret is unset", () => {
    expect(
      () =>
        new AppConfigService(
          makeConfig({
            NODE_ENV: "production",
            JWT_SECRET: "a-real-strong-secret-value",
          }),
        ),
    ).toThrow(/POSTGRES_PASSWORD/);
  });

  it("passes in production with real secrets", () => {
    expect(
      () =>
        new AppConfigService(
          makeConfig({
            NODE_ENV: "production",
            JWT_SECRET: "a-real-strong-secret-value",
            POSTGRES_PASSWORD: "a-strong-db-password",
          }),
        ),
    ).not.toThrow();
  });

  it("allows placeholders outside production (warns only)", () => {
    expect(
      () =>
        new AppConfigService(
          makeConfig({
            NODE_ENV: "development",
            JWT_SECRET: "replace-me",
            POSTGRES_PASSWORD: "truckmoov",
          }),
        ),
    ).not.toThrow();
  });
});

describe("AppConfigService.eventAcceptUnsigned", () => {
  it("defaults to false and is true only for the string true", () => {
    expect(new AppConfigService(makeConfig({})).eventAcceptUnsigned).toBe(false);
    expect(new AppConfigService(makeConfig({ EVENT_ACCEPT_UNSIGNED: "" })).eventAcceptUnsigned).toBe(false);
    expect(new AppConfigService(makeConfig({ EVENT_ACCEPT_UNSIGNED: "true" })).eventAcceptUnsigned).toBe(true);
  });
});

describe("AppConfigService.kyc", () => {
  it("leaves the order empty when unset, so the catalogue order applies", () => {
    expect(new AppConfigService(makeConfig({})).kyc.providerOrder).toEqual([]);
  });

  it("takes the order from KYC_PROVIDER_ORDER, ignoring blanks", () => {
    const config = new AppConfigService(
      makeConfig({ KYC_PROVIDER_ORDER: " dojah , ,qoreid " }),
    );

    expect(config.kyc.providerOrder).toEqual(["dojah", "qoreid"]);
  });

  it("gives a provider call ten seconds unless told otherwise", () => {
    expect(new AppConfigService(makeConfig({})).kyc.providerTimeoutMs).toBe(10_000);
    expect(
      new AppConfigService(makeConfig({ KYC_PROVIDER_TIMEOUT_MS: "4000" })).kyc.providerTimeoutMs,
    ).toBe(4000);
  });

  it("checks device partner KYC unless switched off with false", () => {
    expect(new AppConfigService(makeConfig({})).kyc.devicePartnerChecksEnabled).toBe(true);
    expect(
      new AppConfigService(makeConfig({ DEVICE_PARTNER_KYC_CHECKS_ENABLED: "false" })).kyc.devicePartnerChecksEnabled,
    ).toBe(false);
  });

  it("reads the provider credentials under their existing names", () => {
    const config = new AppConfigService(
      makeConfig({
        QOREID_CLIENT_ID: "qoreid-id",
        QOREID_SECRET: "qoreid-secret",
        DOJAH_APP_ID: "dojah-app",
        DOJAH_SECRET_KEY: "dojah-secret",
      }),
    );

    expect(config.kyb.qoreid).toMatchObject({ clientId: "qoreid-id", secret: "qoreid-secret" });
    expect(config.kyb.dojah).toMatchObject({ appId: "dojah-app", secretKey: "dojah-secret" });
  });
});

describe("AppConfigService.documentExtraction", () => {
  it("has no static token: the extractor takes a projected service token", () => {
    const config = new AppConfigService(makeConfig({ DOC_EXTRACTOR_URL: "http://extractor" }));

    expect(config.documentExtraction).toEqual({ serviceUrl: "http://extractor" });
  });
});

describe("AppConfigService.kyc timeout safety", () => {
  // NaN or negative reaches setTimeout as 0, so a typo must fall back to the default.
  for (const value of ["not-a-number", "0", "-1", "999999999", "1e9"]) {
    it(`falls back to ten seconds for KYC_PROVIDER_TIMEOUT_MS=${value}`, () => {
      const config = new AppConfigService(
        makeConfig({ KYC_PROVIDER_TIMEOUT_MS: value }),
      );

      expect(config.kyc.providerTimeoutMs).toBe(10_000);
    });
  }

  it("accepts the documented range, including both ends", () => {
    for (const value of ["1000", "60000"]) {
      const config = new AppConfigService(
        makeConfig({ KYC_PROVIDER_TIMEOUT_MS: value }),
      );

      expect(config.kyc.providerTimeoutMs).toBe(Number(value));
    }
  });

  it("allows no caller to open a verification unless one is named", () => {
    expect(new AppConfigService(makeConfig({})).kyc.allowedCallers).toEqual([]);
    expect(
      new AppConfigService(
        makeConfig({ KYC_ALLOWED_CALLERS: " Fleet-Sync , partner-api , fleet-sync " }),
      ).kyc.allowedCallers,
    ).toEqual(["fleet-sync", "partner-api"]);
  });

  it("sweeps every thirty seconds in batches of twenty-five by default", () => {
    expect(new AppConfigService(makeConfig({})).kyc.sweep).toEqual({
      intervalMs: 30_000,
      firstDelayMs: 15_000,
      batchSize: 25,
      leaseMs: 300_000,
    });
  });

  it("keeps a sweep interval that an interval cannot run with", () => {
    expect(
      new AppConfigService(makeConfig({ KYC_SWEEP_INTERVAL_MS: "0" })).kyc.sweep
        .intervalMs,
    ).toBe(30_000);
    expect(
      new AppConfigService(makeConfig({ KYC_SWEEP_BATCH_SIZE: "100000" })).kyc
        .sweep.batchSize,
    ).toBe(25);
  });

  it("lower-cases and de-duplicates the provider order", () => {
    const config = new AppConfigService(
      makeConfig({ KYC_PROVIDER_ORDER: " Dojah , QOREID , dojah " }),
    );

    expect(config.kyc.providerOrder).toEqual(["dojah", "qoreid"]);
  });
});
