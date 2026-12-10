import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpDocumentExtractor } from "@auth/kyc/infrastructure/extraction/http-document.extractor";

const document = {
  documentId: "document-1",
  documentType: "cac_document" as const,
  mimeType: "application/pdf",
  bytes: Buffer.from("%PDF-1.4 test"),
};

let tokenDir: string;

function config(overrides: { serviceUrl?: string; devSecret?: string } = {}) {
  return {
    documentExtraction: { serviceUrl: overrides.serviceUrl ?? "https://extractor.test" },
    identity: {
      serviceTokenDir: tokenDir,
      serviceAuthDevSecret: overrides.devSecret ?? "",
      legacySecret: "",
    },
  } as never;
}

function writeToken(value = "projected-token") {
  mkdirSync(join(tokenDir, "doc-extractor"), { recursive: true });
  writeFileSync(join(tokenDir, "doc-extractor", "token"), value);
}

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

describe("Document extractor identity", () => {
  beforeEach(() => {
    tokenDir = mkdtempSync(join(tmpdir(), "kyc-tokens-"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(tokenDir, { recursive: true, force: true });
  });

  it("presents the projected token for the doc-extractor audience", async () => {
    writeToken();
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return reply(200, { engine: "paddle", engineVersion: "2.7", fields: [] });
      }),
    );

    const extraction = await new HttpDocumentExtractor(config()).extract(document);

    expect(calls[0].url).toBe("https://extractor.test/extract");
    expect(calls[0].init.headers).toMatchObject({ "x-service-token": "projected-token" });
    expect((calls[0].init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(extraction.engine).toBe("paddle");
    expect(extraction.outcome).toBe("extracted");
  });

  it("makes no request when it has no identity to present", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    const extraction = await new HttpDocumentExtractor(config()).extract(document);

    expect(fetch).not.toHaveBeenCalled();
    expect(extraction.fields).toEqual([]);
    expect(extraction.engine).toBe("none");
    expect(extraction.engineVersion).toBe("no service identity");
    expect(extraction.outcome).toBe("unavailable");
  });

  it("records a refusal as not authorised", async () => {
    writeToken();
    vi.stubGlobal("fetch", vi.fn(async () => reply(403, {})));

    const extraction = await new HttpDocumentExtractor(config()).extract(document);

    expect(extraction.engineVersion).toBe("not authorised");
    expect(extraction.fields).toEqual([]);
    // A refused identity is a configuration problem, not a verdict on the document.
    expect(extraction.outcome).toBe("unavailable");
  });

  it("records a 503 as try later, with the receiver's own hint", async () => {
    writeToken();
    vi.stubGlobal("fetch", vi.fn(async () => reply(503, {}, { "retry-after": "30" })));

    const extraction = await new HttpDocumentExtractor(config()).extract(document);

    expect(extraction.engineVersion).toBe("try later, retry after 30");
    expect(extraction.outcome).toBe("unavailable");
  });

  it("rejects a document the extractor could not read", async () => {
    writeToken();
    vi.stubGlobal("fetch", vi.fn(async () => reply(422, {})));

    const extraction = await new HttpDocumentExtractor(config()).extract(document);

    expect(extraction.outcome).toBe("rejected");
    expect(extraction.fields).toEqual([]);
  });

  it.each([404, 408])("retries a %i, which is our fault and not the document's", async (status) => {
    writeToken();
    vi.stubGlobal("fetch", vi.fn(async () => reply(status, {})));

    const extraction = await new HttpDocumentExtractor(config()).extract(document);

    expect(extraction.outcome).toBe("unavailable");
    expect(extraction.engineVersion).toBe(`responded ${status}`);
  });

  it("keeps an extraction to the known fields and clamps its confidence", async () => {
    writeToken();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        reply(200, {
          engine: "paddle",
          engineVersion: "2.7",
          fields: [
            { field: "rc_number", value: "RC1234567", confidence: 1.7 },
            { field: "photograph", value: "base64...", confidence: 0.9 },
            { field: "address", value: "12 Marina", confidence: "high" },
          ],
        }),
      ),
    );

    const extraction = await new HttpDocumentExtractor(config()).extract(document);

    expect(extraction.fields).toEqual([
      { field: "rc_number", value: "RC1234567", confidence: 1 },
      { field: "address", value: "12 Marina", confidence: 0 },
    ]);
  });

  it("never puts a document value or a transport error in the reason", async () => {
    writeToken();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connect ECONNREFUSED https://extractor.test/extract");
      }),
    );

    const extraction = await new HttpDocumentExtractor(config()).extract(document);

    expect(extraction.engineVersion).toBe("request failed");
    expect(extraction.outcome).toBe("unavailable");
    expect(JSON.stringify(extraction)).not.toContain("ECONNREFUSED");
  });

  it("gives up on a stalled extractor instead of holding the request", async () => {
    vi.useFakeTimers();
    try {
      writeToken();
      let signal: AbortSignal | undefined;
      let rejectFetch: (error: Error) => void = () => undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((_url: string, init: RequestInit) => {
          signal = init.signal ?? undefined;
          return new Promise((_resolve, reject) => {
            rejectFetch = reject;
          });
        }),
      );

      const pending = new HttpDocumentExtractor(config()).extract(document);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(signal?.aborted).toBe(true);
      rejectFetch(Object.assign(new Error("aborted"), { name: "AbortError" }));
      await expect(pending).resolves.toMatchObject({
        engineVersion: "request failed",
        outcome: "unavailable",
        fields: [],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing when no extractor is configured", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    const extraction = await new HttpDocumentExtractor(config({ serviceUrl: "" })).extract(document);

    expect(fetch).not.toHaveBeenCalled();
    expect(extraction.engineVersion).toBe("not configured");
    expect(extraction.outcome).toBe("unavailable");
  });
});
