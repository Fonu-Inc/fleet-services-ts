import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, paginate, parseIdsQuery } from "@shared/pagination";

const rows = Array.from({ length: 45 }, (_, index) => index + 1);

describe("paginate", () => {
  it("defaults to the first page of DEFAULT_PAGE_SIZE", () => {
    const { items, meta } = paginate(rows, {});
    expect(items).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(items[0]).toBe(1);
    expect(meta).toEqual({ total: 45, page: 1, limit: DEFAULT_PAGE_SIZE, totalPages: 3 });
  });

  it("returns the requested page and a short last page", () => {
    const { items, meta } = paginate(rows, { page: 3, limit: 20 });
    expect(items).toEqual([41, 42, 43, 44, 45]);
    expect(meta.page).toBe(3);
  });

  it("returns an empty page past the end and still reports the total", () => {
    const { items, meta } = paginate(rows, { page: 9, limit: 20 });
    expect(items).toEqual([]);
    expect(meta.total).toBe(45);
  });

  it("reports one page for an empty list", () => {
    expect(paginate([], {}).meta).toEqual({ total: 0, page: 1, limit: DEFAULT_PAGE_SIZE, totalPages: 1 });
  });
});

describe("parseIdsQuery", () => {
  it("is null when no ids were sent, so the list is unfiltered", () => {
    expect(parseIdsQuery(undefined)).toBeNull();
  });

  it("trims, drops blanks and de-duplicates", () => {
    expect([...parseIdsQuery(" a, b,,a ,")!]).toEqual(["a", "b"]);
  });

  it("refuses more ids than one page holds", () => {
    const ids = Array.from({ length: MAX_PAGE_SIZE + 1 }, (_, i) => `id${i}`).join(",");
    expect(() => parseIdsQuery(ids)).toThrow(BadRequestException);
    expect(parseIdsQuery(ids.split(",").slice(0, MAX_PAGE_SIZE).join(","))!.size).toBe(MAX_PAGE_SIZE);
  });
});
