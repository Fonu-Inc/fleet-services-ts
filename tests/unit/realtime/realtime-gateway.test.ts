import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { RealtimeGateway } from '../../../apps/realtime/src/realtime.gateway';
import { RealtimeTokenService } from '../../../apps/realtime/src/realtime-token.service';

const SECRET = 'test-secret';
const ORIGIN = 'https://dev.truckmoov.com';

function config(maxConnections = 2000, origins = [ORIGIN]) {
  return {
    auth: { jwtSecret: SECRET },
    identity: { signingKey: "", publicKeys: "", legacySecret: SECRET },
    realtime: { maxConnections, allowedOrigins: origins, port: 3006, drainSeconds: 10 },
  } as never;
}

function makeToken(tenantId: string, secret = SECRET, expOffsetSeconds = 3600, role = 'ENTERPRISE_ADMIN') {
  const payload = JSON.stringify({
    sub: 'user-1',
    email: 'a@b.com',
    role,
    tenantId,
    exp: Math.floor(Date.now() / 1000) + expOffsetSeconds,
  });
  const encoded = Buffer.from(payload).toString('base64url');
  const signature = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

// origin is null for "handshake carried no Origin header". A default parameter
// would not express that: JS applies the default on an explicit undefined, so
// the case under test would silently receive the allowed origin instead.
function socket(token?: string, origin: string | null = ORIGIN) {
  return {
    handshake: { auth: token ? { token } : {}, headers: origin ? { origin } : {} },
    data: {} as Record<string, unknown>,
    join: vi.fn(),
    emit: vi.fn(),
    disconnect: vi.fn(),
  };
}

function build(maxConnections = 2000, origins = [ORIGIN]) {
  const cfg = config(maxConnections, origins);
  const gateway = new RealtimeGateway(cfg, new RealtimeTokenService(cfg));
  gateway.server = { to: vi.fn(() => ({ emit: vi.fn() })) } as never;
  return gateway;
}

describe('who gets a socket', () => {
  let gateway: RealtimeGateway;

  beforeEach(() => {
    gateway = build();
  });

  it('refuses a token from the admin portal', () => {
    const client = socket(makeToken('system', SECRET, 3600, 'PLATFORM_ADMIN'));

    gateway.handleConnection(client as never);

    expect(client.join).not.toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalled();
  });

  it('admits a valid token and joins the tenant room', () => {
    const client = socket(makeToken('tenant-a'));

    gateway.handleConnection(client as never);

    expect(client.join).toHaveBeenCalledWith('tenant:tenant-a');
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('refuses a socket with no token', () => {
    const client = socket(undefined);

    gateway.handleConnection(client as never);

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('refuses a token signed with a different secret', () => {
    const client = socket(makeToken('tenant-a', 'other-secret'));

    gateway.handleConnection(client as never);

    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('refuses an expired token', () => {
    const client = socket(makeToken('tenant-a', SECRET, -60));

    gateway.handleConnection(client as never);

    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('refuses a tampered payload', () => {
    const token = makeToken('tenant-a');
    const [, signature] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ sub: 'x', email: 'x', role: 'x', tenantId: 'tenant-b', exp: 9999999999 }),
    ).toString('base64url');
    const client = socket(`${forged}.${signature}`);

    gateway.handleConnection(client as never);

    expect(client.disconnect).toHaveBeenCalledWith(true);
  });
});

// CORS does not apply to a WebSocket handshake, so this list is the only guard.
describe('origin allowlist', () => {
  it('refuses an origin that is not listed', () => {
    const gateway = build();
    const client = socket(makeToken('tenant-a'), 'https://evil.example.com');

    gateway.handleConnection(client as never);

    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('refuses a socket with no origin when App Check is not set up', async () => {
    const gateway = build();
    const client = { ...socket(makeToken('tenant-a'), null), connected: true };

    await gateway.handleConnection(client as never);

    expect(client.emit).toHaveBeenCalledWith('refused', { reason: 'app_check_failed' });
    expect(client.join).not.toHaveBeenCalled();
  });

  it('refuses everything when no origins are configured', () => {
    const gateway = build(2000, []);
    const client = socket(makeToken('tenant-a'));

    gateway.handleConnection(client as never);

    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('checks the origin before it looks at the token', () => {
    const gateway = build();
    const client = socket(undefined, 'https://evil.example.com');

    gateway.handleConnection(client as never);

    expect(client.emit).toHaveBeenCalledWith('refused', { reason: 'origin_not_allowed' });
  });
});

// A socket with no Origin header is not a browser: it is admitted only with a valid user
// token and an App Check token proving it is the genuine mobile app.
describe('mobile app sockets', () => {
  function appGateway(genuine: boolean) {
    const cfg = config();
    const appCheck = { verify: vi.fn(async () => genuine) };
    const gateway = new RealtimeGateway(cfg, new RealtimeTokenService(cfg), undefined, appCheck as never);
    gateway.server = { to: vi.fn(() => ({ emit: vi.fn() })) } as never;
    return { gateway, appCheck };
  }
  const appSocket = (token?: string, appCheck?: string) => {
    const client = { ...socket(token, null), connected: true };
    if (appCheck !== undefined) (client.handshake.auth as Record<string, unknown>).appCheck = appCheck;
    return client;
  };

  it('admits a valid token with a genuine App Check token', async () => {
    const { gateway, appCheck } = appGateway(true);
    const client = appSocket(makeToken('tenant-a'), 'app-check-token');

    await gateway.handleConnection(client as never);

    expect(appCheck.verify).toHaveBeenCalledWith('app-check-token');
    expect(client.join).toHaveBeenCalledWith('tenant:tenant-a');
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('refuses a valid token whose App Check token does not verify', async () => {
    const { gateway } = appGateway(false);
    const client = appSocket(makeToken('tenant-a'), 'forged');

    await gateway.handleConnection(client as never);

    expect(client.emit).toHaveBeenCalledWith('refused', { reason: 'app_check_failed' });
    expect(client.join).not.toHaveBeenCalled();
  });

  it('still needs a user token: App Check alone is not an identity', async () => {
    const { gateway, appCheck } = appGateway(true);
    const client = appSocket(undefined, 'app-check-token');

    await gateway.handleConnection(client as never);

    expect(client.emit).toHaveBeenCalledWith('refused', { reason: 'unauthenticated' });
    expect(appCheck.verify).not.toHaveBeenCalled();
  });

  it('keeps the origin allowlist for any socket that sends an Origin', async () => {
    const { gateway, appCheck } = appGateway(true);
    const client = { ...socket(makeToken('tenant-a'), 'https://evil.example.com'), connected: true };

    await gateway.handleConnection(client as never);

    expect(client.emit).toHaveBeenCalledWith('refused', { reason: 'origin_not_allowed' });
    expect(appCheck.verify).not.toHaveBeenCalled();
  });

  it('does not admit a socket that left while App Check was being checked', async () => {
    const { gateway } = appGateway(true);
    const client = { ...appSocket(makeToken('tenant-a'), 'app-check-token'), connected: false };

    await gateway.handleConnection(client as never);

    expect(client.join).not.toHaveBeenCalled();
    expect(gateway.openConnections()).toBe(0);
  });
});

describe('connection cap', () => {
  it('refuses past the cap rather than degrading everyone', () => {
    const gateway = build(2);

    for (let i = 0; i < 2; i += 1) {
      gateway.handleConnection(socket(makeToken('tenant-a')) as never);
    }
    const overflow = socket(makeToken('tenant-a'));
    gateway.handleConnection(overflow as never);

    expect(gateway.openConnections()).toBe(2);
    expect(overflow.emit).toHaveBeenCalledWith('refused', { reason: 'capacity_reached', retryAfterSeconds: expect.any(Number) });
  });

  it('frees a slot on disconnect', () => {
    const gateway = build(1);
    const client = socket(makeToken('tenant-a'));
    gateway.handleConnection(client as never);

    gateway.handleDisconnect(client as never);

    expect(gateway.openConnections()).toBe(0);
  });

  it('does not free a slot for a socket that was never admitted', () => {
    const gateway = build(1);
    gateway.handleConnection(socket(makeToken('tenant-a')) as never);
    const refused = socket(undefined);
    gateway.handleConnection(refused as never);

    gateway.handleDisconnect(refused as never);

    expect(gateway.openConnections()).toBe(1);
  });
});

describe('delivery', () => {
  it('emits into the tenant room and nowhere else', () => {
    const gateway = build();
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    gateway.server = { to } as never;

    gateway.emitToTenant('tenant-a', 'mailbox.updated', { newMessages: 2 });

    expect(to).toHaveBeenCalledWith('tenant:tenant-a');
    expect(emit).toHaveBeenCalledWith('mailbox.updated', { newMessages: 2 });
  });
});

describe('owner operator sockets', () => {
  function scoped(scope: string[] | null | undefined) {
    const cfg = config();
    const scopes = { vehicleIdsFor: vi.fn(async () => scope) };
    const gateway = new RealtimeGateway(cfg, new RealtimeTokenService(cfg), scopes as never);
    gateway.server = { to: vi.fn(() => ({ emit: vi.fn() })) } as never;
    return { gateway, scopes };
  }
  const ownerSocket = () => ({ ...socket(makeToken('tenant-a', SECRET, 3600, 'OWNER_OPERATOR')), connected: true });

  it('joins only their own vehicles when limited to them', async () => {
    const { gateway, scopes } = scoped(['veh-1', 'veh-2']);
    const client = ownerSocket();

    await gateway.handleConnection(client as never);

    expect(scopes.vehicleIdsFor).toHaveBeenCalledWith('tenant-a', 'user-1');
    expect(client.join).toHaveBeenCalledWith(['tenant-scoped:tenant-a', 'owner:tenant-a:user-1', 'vehicle:tenant-a:veh-1', 'vehicle:tenant-a:veh-2']);
    expect(client.join).not.toHaveBeenCalledWith('tenant:tenant-a');
    expect(gateway.hasScopedSockets('tenant-a')).toBe(true);

    gateway.handleDisconnect(client as never);
    expect(gateway.hasScopedSockets('tenant-a')).toBe(false);
  });

  it('joins the tenant room when they run their own organisation', async () => {
    const { gateway } = scoped(null);
    const client = ownerSocket();

    await gateway.handleConnection(client as never);

    expect(client.join).toHaveBeenCalledWith('tenant:tenant-a');
  });

  it('refuses when fleet cannot say which vehicles are theirs', async () => {
    const { gateway } = scoped(undefined);
    const client = ownerSocket();

    await gateway.handleConnection(client as never);

    expect(client.join).not.toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalled();
  });
});

describe('owner operator rooms', () => {
  it('pushes newly added vehicles and their own counts to the owner room only', () => {
    const cfg = config();
    const gateway = new RealtimeGateway(cfg, new RealtimeTokenService(cfg));
    const socketsJoin = vi.fn();
    const emit = vi.fn();
    gateway.server = { in: vi.fn(() => ({ socketsJoin })), to: vi.fn(() => ({ emit })) } as never;

    gateway.addOwnedVehicles('tenant-a', 'op-1', ['veh-9']);
    gateway.emitToOwner('tenant-a', 'op-1', 'tracking.counts', { active: 1 });

    expect(gateway.server.in).toHaveBeenCalledWith('owner:tenant-a:op-1');
    expect(socketsJoin).toHaveBeenCalledWith(['vehicle:tenant-a:veh-9']);
    expect(gateway.server.to).toHaveBeenCalledWith('owner:tenant-a:op-1');
    expect(emit).toHaveBeenCalledWith('tracking.counts', { active: 1 });
  });
});

describe('live tracking permission', () => {
  function withAccess(access: unknown) {
    const cfg = config();
    const client = { get: vi.fn(async () => access) };
    const gateway = new RealtimeGateway(cfg, new RealtimeTokenService(cfg), undefined, undefined, client as never);
    gateway.server = { to: vi.fn(() => ({ emit: vi.fn() })) } as never;
    return gateway;
  }
  const connected = (token: string) => ({ ...socket(token), connected: true });

  it('refuses a tenant user without tenant.tracking.read', async () => {
    const gateway = withAccess({ userId: 'user-1', tenantId: 'tenant-a', portal: 'tenant', active: true, permissions: ['tenant.billing.read'] });
    const client = connected(makeToken('tenant-a', SECRET, 3600, 'FINANCE_VIEWER'));

    await gateway.handleConnection(client as never);

    expect(client.join).not.toHaveBeenCalled();
    expect(client.emit).toHaveBeenCalledWith('refused', { reason: 'forbidden' });
  });

  it('refuses when auth cannot say what the user may do', async () => {
    const gateway = withAccess(undefined);
    const client = connected(makeToken('tenant-a'));

    await gateway.handleConnection(client as never);

    expect(client.join).not.toHaveBeenCalled();
  });

  it('admits a user who may see live tracking', async () => {
    const gateway = withAccess({ userId: 'user-1', tenantId: 'tenant-a', portal: 'tenant', active: true, permissions: ['tenant.tracking.read'] });
    const client = connected(makeToken('tenant-a'));

    await gateway.handleConnection(client as never);

    expect(client.join).toHaveBeenCalledWith('tenant:tenant-a');
  });
});
