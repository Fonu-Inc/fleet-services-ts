import { describe, expect, it, vi } from 'vitest';
import { NatsLink } from '../../../apps/realtime/src/nats-link.service';

function refusedSubscription(subject: string) {
  return {
    getSubject: () => subject,
    unsubscribe: () => undefined,
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.reject(new Error(`Permissions Violation for Subscription to "${subject}"`)),
    }),
  };
}

describe('NatsLink', () => {
  it('logs a refused subscription instead of failing the process', async () => {
    const link = new NatsLink({} as never);
    const subscribe = vi.fn((subject: string) => refusedSubscription(subject));
    vi.spyOn(link, 'connectOnce').mockResolvedValue({ subscribe } as never);
    const error = vi.spyOn((link as unknown as { logger: { error(m: string): void } }).logger, 'error').mockImplementation(() => undefined);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    await link.subscribe('tm.*.device_order.stock_available', () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off('unhandledRejection', unhandled);

    expect(unhandled).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('nats_subscription_ended:tm.*.device_order.stock_available:Permissions Violation'));
  });
});
