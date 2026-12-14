import { Controller, Get, GoneException, Inject, Param, UseGuards } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { Public } from "@shared/rbac";
import {
  ShareLinkExpiredError,
  ViewSharedLocationUseCase,
} from "./contexts/fleet/tracking/application/share-location.use-cases";
import { RateLimitGuard } from "./rate-limit.guard";
import { on, rethrowAs } from "@shared/errors";

// Expired, revoked and never-existed are one answer, so a guessed token never learns it was once real.
const shareLinkRules = [on(ShareLinkExpiredError, () => new GoneException("This tracking link is no longer available"))];

/**
 * The customer-facing tracking link.
 *
 * Unauthenticated by design: the recipient is someone waiting on a delivery,
 * not a user of the platform. It is deliberately not `@TenantScoped()` — the
 * tenant comes from the token, and there is no session to read one from.
 *
 * Excluded from the public documentation: the URL is only ever useful with a
 * token, and listing it invites enumeration.
 */
@ApiExcludeController()
@Public()
@UseGuards(RateLimitGuard)
@Controller("track")
export class PublicTrackingController {
  constructor(
    @Inject(ViewSharedLocationUseCase) private readonly viewShared: ViewSharedLocationUseCase,
  ) {}

  @Get(":token")
  async view(@Param("token") token: string) {
    return rethrowAs(async () => {
      return { status: true, message: "success", data: await this.viewShared.execute(token) };
    }, shareLinkRules);
  }
}
