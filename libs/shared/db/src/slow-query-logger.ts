import { Logger } from "@nestjs/common";
import { DefaultLogger, type LogContext, type LoggerOptions, type Logger as OrmLogger } from "@mikro-orm/core";

const DEFAULT_THRESHOLD_MS = 250;
const MAX_QUERY_LENGTH = 800;

// MikroORM hands logQuery the parameterized statement (query-params is disabled
// in the services). Also redact constants that were written into raw SQL.
const TOKENS = /--[^\r\n]*|\/\*|(?:[eE]|[uU]&)?'|(?:"(?:""|[^"])*")|\$[A-Za-z_][\w]*\$|\$\$|\$\d+|\b(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)\b|\.\d+(?:[eE][+-]?\d+)?/g;

export function slowQueryShape(sql: string): string {
  TOKENS.lastIndex = 0;
  let shape = "";
  let next = 0;
  let match: RegExpExecArray | null;
  while (shape.length < MAX_QUERY_LENGTH && (match = TOKENS.exec(sql))) {
    shape += sql.slice(next, match.index);
    const token = match[0];
    if (token === "/*") {
      let depth = 1;
      let end = TOKENS.lastIndex;
      while (depth > 0 && end < sql.length) {
        if (sql.startsWith("/*", end)) { depth++; end += 2; }
        else if (sql.startsWith("*/", end)) { depth--; end += 2; }
        else end++;
      }
      if (depth > 0) return "[unrecognized query]";
      TOKENS.lastIndex = end;
    } else if (token.endsWith("'")) {
      const escapes = /^[eE]/.test(token);
      let end = TOKENS.lastIndex;
      let closed = false;
      while (end < sql.length) {
        if ((escapes && sql[end] === "\\") || (sql[end] === "'" && sql[end + 1] === "'")) end += 2;
        else if (sql[end++] === "'") { closed = true; break; }
      }
      if (!closed) return "[unrecognized query]";
      TOKENS.lastIndex = end;
      shape += "?";
    } else if (token.startsWith("--")) {
      shape += " ";
    } else if (token.startsWith('"')) {
      shape += token;
    } else if (token.startsWith("$") && token.endsWith("$")) {
      const end = sql.indexOf(token, TOKENS.lastIndex);
      if (end < 0) return "[unrecognized query]";
      TOKENS.lastIndex = end + token.length;
      shape += "?";
    } else {
      shape += "?";
    }
    if (token === "/*") shape += " ";
    next = TOKENS.lastIndex;
  }
  if (shape.length < MAX_QUERY_LENGTH) shape += sql.slice(next, next + MAX_QUERY_LENGTH);
  return shape.replace(/\s+/g, " ").trim().slice(0, MAX_QUERY_LENGTH);
}

export function slowQueryLogger(service: string, rawThreshold = process.env.DB_SLOW_QUERY_THRESHOLD_MS): (options: LoggerOptions) => OrmLogger {
  const parsed = rawThreshold?.trim() ? Number(rawThreshold) : DEFAULT_THRESHOLD_MS;
  const threshold = Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_THRESHOLD_MS;
  const logger = new Logger("Database");

  return (options: LoggerOptions) => new class extends DefaultLogger {
    override logQuery(context: LogContext & { query: string }): void {
      // Do not forward SQL to the default logger; it could contain raw values.
      if (!threshold || context.took == null || context.took < threshold) return;
      logger.warn(`db_slow_query ${JSON.stringify({
        service, duration_ms: context.took, outcome: context.level === "error" ? "error" : "ok",
        query: slowQueryShape(context.query),
      })}`);
    }
  }(options);
}
