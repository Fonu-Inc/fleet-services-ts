import { Logger } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { slowQueryLogger, slowQueryShape } from "@shared/db";

describe("slow PostgreSQL query logging", () => {
  it("retains the operation and table, never parameters, literals or comments", () => {
    expect(slowQueryShape(`/* outer /* inner */ secret */
      select * from "fleet_devices" where "imei" = '359778123456789' and id = $2
        and count > 123.5e-2 and tag = E'private\\'text' and body = $tag$another secret$tag$
        and label = 'name''s field' -- private comment`))
      .toBe('select * from "fleet_devices" where "imei" = ? and id = ? and count > ? and tag = ? and body = ? and label = ?');
  });

  it("logs only queries at the threshold, including failed queries without error contents", () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    try {
      const logger = slowQueryLogger("fleet", "250")({ writer: vi.fn() });
      logger.logQuery({ query: "select 1", took: 249 });
      logger.logQuery({ query: "select * from fleet_devices where id = $1", params: ["private"], took: 250, level: "error" });
      expect(warn).toHaveBeenCalledWith('db_slow_query {"service":"fleet","duration_ms":250,"outcome":"error","query":"select * from fleet_devices where id = ?"}');
      slowQueryLogger("fleet", "0")({ writer: vi.fn() }).logQuery({ query: "select 1", took: 1000 });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
