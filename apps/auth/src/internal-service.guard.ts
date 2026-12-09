import {
  Inject,
  Injectable,
  NotFoundException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  InternalCallerService,
  type IncomingHeaders,
} from './internal-caller.service';

/**
 * Admits only a service token on the route's allow-list, before the body is
 * validated: an outsider must not learn which fields a route it cannot use expects.
 *
 * Every refusal is a 404, the same answer the router gives for a path it does
 * not know, so the route's existence is not disclosed either.
 */
@Injectable()
export class InternalServiceGuard implements CanActivate {
  constructor(
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: IncomingHeaders }>();
    const caller = await this.callers.serviceFor(
      request.headers,
      this.config.kyc.allowedCallers,
    );
    if (!caller) throw new NotFoundException();
    return true;
  }
}
