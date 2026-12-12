import { Controller, Get, Headers, Inject, NotFoundException, Param, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController, ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Portals, SignedIn } from '@shared/access';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { AccessResolver } from './access-resolver';
import { InternalCallerService, type IncomingHeaders } from './internal-caller.service';
import { FeatureFlagsService } from './feature-flags.service';

const ACCESS_CALLERS = ['fleet', 'dispatch', 'notification', 'tracking', 'realtime'];

/** Every other service asks here what a user may do, instead of trusting the token. */
@ApiExcludeController()
@Portals('service')
@Controller('internal/access')
export class InternalAccessController {
  constructor(
    @Inject(AccessResolver) private readonly resolver: AccessResolver,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
  ) {}

  @Get(':userId')
  async access(@Param('userId') userId: string, @Headers() headers: IncomingHeaders) {
    if (!(await this.callers.serviceFor(headers, ACCESS_CALLERS))) {
      throw new UnauthorizedException('Invalid service token');
    }
    const access = await this.resolver.resolve(this.users, userId);
    if (!access) throw new NotFoundException('user not found');
    return { status: true, message: 'success', data: access };
  }
}

/** What the signed-in user can do, and nothing about what exists beyond that. */
@ApiTags('Auth')
@Portals('tenant', 'admin', 'installer')
@SignedIn()
@Controller('capabilities')
export class CapabilitiesController {
  constructor(
    @Inject(AccessResolver) private readonly resolver: AccessResolver,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
  ) {}

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: "The signed-in user's permissions, for deciding which features to show" })
  @ApiOkResponse({ description: 'Portal and permissions' })
  async capabilities(@Headers('authorization') authorization?: string) {
    const [scheme, token] = (authorization ?? '').split(' ');
    const user = scheme?.toLowerCase() === 'bearer' && token ? this.tokens.resolveAccessToken(token) : null;
    const access = user ? await this.resolver.resolve(this.users, user.id) : null;
    if (!access?.active) throw new UnauthorizedException('missing or invalid authorization');
    return { status: true, message: 'success', data: { portal: access.portal, permissions: access.permissions } };
  }
}

/** The feature keys on for the signed-in user's organisation, for showing and hiding screens. */
@ApiTags('Auth')
@Portals('tenant', 'admin', 'installer')
@SignedIn()
@Controller('features')
export class FeaturesController {
  constructor(
    @Inject(AccessResolver) private readonly resolver: AccessResolver,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService,
  ) {}

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: "Feature keys switched on for the signed-in user's organisation" })
  @ApiOkResponse({ description: '{ version, organizationType, features }' })
  async features(@Headers('authorization') authorization?: string) {
    const [scheme, token] = (authorization ?? '').split(' ');
    const user = scheme?.toLowerCase() === 'bearer' && token ? this.tokens.resolveAccessToken(token) : null;
    const access = user ? await this.resolver.resolve(this.users, user.id) : null;
    if (!access?.active) throw new UnauthorizedException('missing or invalid authorization');
    return {
      status: true,
      message: 'success',
      data: { version: await this.flags.version(), organizationType: access.organizationType, features: access.features },
    };
  }
}

const PLATFORM_INVITES = ['invites_partners', 'invites_installers', 'invites_admins'] as const;

/** Which account types are open, for the sign-up pages, and which platform invites. */
@ApiTags('Auth')
@Portals('public')
@Controller('public/features')
export class PublicFeaturesController {
  constructor(@Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}

  @Get()
  @ApiOperation({ summary: 'Whether owner operator and enterprise accounts, and platform invites, are available' })
  @ApiOkResponse({ description: '{ owner_operator, enterprise, invites_partners, invites_installers, invites_admins }' })
  async roots() {
    const [roots, ...invites] = await Promise.all([
      this.flags.roots(),
      ...PLATFORM_INVITES.map((key) => this.flags.isOn(key)),
    ]);
    return { status: true, message: 'success', data: { ...roots, ...Object.fromEntries(PLATFORM_INVITES.map((key, i) => [key, invites[i]])) } };
  }
}
