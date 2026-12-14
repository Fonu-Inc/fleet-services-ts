import {
  ForbiddenException,
  Inject,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import { catchError, type Observable } from "rxjs";
import { CALLER_AUDIENCE, PORTAL_ENFORCEMENT, routeNotFound, type CallerAudienceResolver, type RequestLike } from "./portals";
import { PortalGuard } from "./portal.guard";

const SPOKEN_REFUSALS = new Set(["account_type_disabled", "invites_disabled"]);

/** A 403 from inside a handler answers as a missing route too, so nothing reveals the route exists. */
@Injectable()
export class HideForbiddenInterceptor implements NestInterceptor {
  constructor(
    @Inject(PortalGuard) private readonly guard: PortalGuard,
    @Inject(CALLER_AUDIENCE) private readonly callers: CallerAudienceResolver,
    @Inject(PORTAL_ENFORCEMENT) private readonly enforce: boolean,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<RequestLike>();
    return next.handle().pipe(
      catchError(async (error: unknown) => {
        if (!(error instanceof ForbiddenException)) throw error;
        // These say what is switched off, never that a route exists.
        const body = error.getResponse();
        if (typeof body === "object" && SPOKEN_REFUSALS.has((body as { code?: unknown }).code as string)) throw error;
        this.guard.refuse(req, await this.callers.resolve(req), "forbidden");
        throw this.enforce ? routeNotFound(req) : error;
      }),
    );
  }
}
