import { describe, expect, it, vi } from 'vitest';
import { from, lastValueFrom, of, throwError } from 'rxjs';
import { MinResponseTimeInterceptor } from '../../../apps/auth/src/min-response-time.interceptor';
import { DbIdentityProvider } from '../../../apps/auth/src/contexts/auth/session/infrastructure/db-identity.provider';

const interceptor = (floorMs: number) => new MinResponseTimeInterceptor({ auth: { loginMinResponseMs: floorMs } } as never);

async function timed(run: () => Promise<unknown>) {
  const started = Date.now();
  await run().catch(() => undefined);
  return Date.now() - started;
}

describe('sign-in timing', () => {
  it('holds a success and an error to the same floor', async () => {
    const floor = interceptor(80);
    const ok = await timed(() => lastValueFrom(floor.intercept({}, { handle: () => of('session') })));
    const failed = await timed(() => lastValueFrom(floor.intercept({}, { handle: () => throwError(() => new Error('Invalid credentials')) })));
    expect(ok).toBeGreaterThanOrEqual(78);
    expect(failed).toBeGreaterThanOrEqual(78);
    expect(Math.abs(ok - failed)).toBeLessThan(40);
  });

  it('releases an answer that overran on the next multiple', async () => {
    const slow = () => new Promise((resolve) => setTimeout(() => resolve('late'), 100));
    const took = await timed(() => lastValueFrom(interceptor(80).intercept({}, { handle: () => from(slow()) })));
    expect(took).toBeGreaterThanOrEqual(158);
    expect(took).toBeLessThan(220);
  });

  it('passes the answer and the error through unchanged', async () => {
    const floor = interceptor(0);
    expect(await lastValueFrom(floor.intercept({}, { handle: () => of('session') }))).toBe('session');
    await expect(lastValueFrom(floor.intercept({}, { handle: () => throwError(() => new Error('nope')) }))).rejects.toThrow('nope');
  });

  it('hashes the password for an unknown email too', async () => {
    const verify = vi.fn(async () => false);
    const provider = new DbIdentityProvider({ findByEmail: async () => null } as never, { verify } as never);
    await expect(provider.verifyCredentials('ghost@example.com', 'x', 'tenant')).rejects.toThrow();
    expect(verify).toHaveBeenCalledOnce();
  });
});
