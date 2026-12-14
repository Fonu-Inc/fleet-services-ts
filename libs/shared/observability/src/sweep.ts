import type { Logger } from "@nestjs/common";

/** A failed tick is logged instead of escaping as an unhandled rejection; the next tick runs regardless. */
export function sweepSafely(
  logger: Logger,
  name: string,
  run: () => Promise<unknown>,
): void {
  void run().catch((error: unknown) => {
    logger.error(`${name}_sweep_failed:${error instanceof Error ? error.message : "unknown"}`);
  });
}
