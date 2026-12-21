// Nest relies on emitted decorator metadata for DI in test bootstrap paths.
import "reflect-metadata";

// Vitest sets NODE_ENV=test; backend runtime only supports development/production.
process.env.NODE_ENV = "development";

// The tests have no shared Redis; counters there would also outlive a run.
process.env.REDIS_ENABLED = "false";

// Contract tests boot without a database; the production retry would outlast their 120s timeout.
process.env.DB_CONNECT_ATTEMPTS = "8";

// Sign-in answers are held to a floor in production; the timing test sets its own.
process.env.LOGIN_MIN_RESPONSE_MS ??= "0";

// Suites that test refusals set "enforce" themselves; the rest predate enforcement as the default.
process.env.PORTAL_ENFORCEMENT ??= "log";
process.env.PERMISSION_ENFORCEMENT ??= "log";
process.env.LEGACY_TOKENS_ACCEPTED ??= "true";
