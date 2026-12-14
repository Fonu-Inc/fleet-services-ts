export type Result<T, E = unknown> = { ok: true; value: T } | { ok: false; error: E };

export type ErrorType<E extends Error> = abstract new (...args: never[]) => E;

export type ErrorRule = { type: ErrorType<Error>; map: (error: Error) => Error };

export type Work<T> = () => T | Promise<T>;

export function on<E extends Error>(type: ErrorType<E>, map: (error: E) => Error): ErrorRule {
  return { type, map: map as (error: Error) => Error };
}

export async function attempt<T>(work: Work<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error };
  }
}

// The first matching rule wins, so list subclasses before their parents.
export async function rethrowAs<T>(work: Work<T>, rules: readonly ErrorRule[]): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const rule = rules.find(({ type }) => error instanceof type);
    throw rule ? rule.map(error as Error) : error;
  }
}

export async function orFallback<T, F>(
  work: Work<T>,
  fallback: F,
  onError: (error: unknown) => void,
): Promise<T | F> {
  try {
    return await work();
  } catch (error) {
    onError(error);
    return fallback;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
