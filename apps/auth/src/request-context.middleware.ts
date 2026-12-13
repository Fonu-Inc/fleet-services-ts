import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { clientIpFrom } from '@shared/http';
import { runWithRequestContext } from './request-context';

type MiddlewareNext = (error?: unknown) => void;

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  use(req: { headers?: Record<string, unknown>; protocol?: string; hostname?: string; get?: (name: string) => string | undefined }, _res: unknown, next: MiddlewareNext): void {
    const ipAddress = clientIpFrom(req as never, {
      trustedProxies: this.config.audit.trustedProxies,
      header: this.config.audit.clientIpHeader,
    });

    // The rest of the request runs inside the context, so anything it calls
    // can read the address without being handed it.
    const agent = req.headers?.['user-agent'];
    const userAgent = typeof agent === 'string' && agent.trim() ? agent.slice(0, 400) : null;
    // hostname honours X-Forwarded-Host from trusted proxies; the raw Host header only adds a local port.
    const raw = req.get?.('host');
    const host = raw && req.hostname && raw.startsWith(`${req.hostname}:`) ? raw : req.hostname;
    const origin = host && req.protocol ? `${req.protocol}://${host}` : null;
    runWithRequestContext({ ipAddress, userAgent, origin }, () => next());
  }
}
