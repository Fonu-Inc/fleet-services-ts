import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { VEHICLE_PAPER_TYPES } from '@shared/devices';
import { rethrowAs, on } from '@shared/errors';
import { MAX_DOCUMENT_UPLOAD_BYTES, uploadLimits } from '@shared/http';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { Role, normalizeRole } from '@shared/rbac';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { InvalidDocumentFileError, OnboardingValidationError } from '@auth/onboarding';
import type { UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import { TenantVehiclePapersService } from './tenant-vehicle-papers.service';

const MANAGERS = [Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR];
const READERS = [...MANAGERS, Role.OPERATIONS_MANAGER, Role.DISPATCHER];

@ApiTags('Vehicle Papers')
@ApiBearerAuth()
@Portals('tenant')
@OnResource('tenant.vehicles')
@Controller('vehicle-papers')
export class TenantVehiclePapersController {
  constructor(
    @Inject(TenantVehiclePapersService) private readonly papers: TenantVehiclePapersService,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
  ) {}

  @Get()
  @ApiOperation({ summary: "Each vehicle's licence, proof of ownership and roadworthiness certificate: the newest check on each, and whether the vehicle is cleared for device requests" })
  @ApiQuery({ name: 'vehicleIds', required: true, description: 'Comma-separated fleet vehicle ids, up to 200' })
  async list(@Query('vehicleIds') vehicleIds?: string, @Headers('authorization') authorization?: string) {
    const tenantId = await this.tenant(authorization, READERS);
    const ids = (vehicleIds ?? '').split(',').map((id) => id.trim()).filter(Boolean);
    return { status: true, message: 'success', data: await this.papers.standing(tenantId, ids) };
  }

  @Post(':vehicleId')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'File one paper for a vehicle added in the app',
    description: 'Runs the onboarding vehicle check on it: the plate, make, model, chassis, engine number and colour against the vehicle, the expiry, and the registry on the proof of ownership. A failed check is returned, not refused, so each paper shows its own reason.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'document_type'],
      properties: { file: { type: 'string', format: 'binary' }, document_type: { type: 'string', enum: [...VEHICLE_PAPER_TYPES] } },
    },
  })
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_DOCUMENT_UPLOAD_BYTES)))
  async upload(
    @Param('vehicleId') vehicleId: string,
    @Body() body: { document_type?: string; documentType?: string } | undefined,
    @UploadedFile() file: UploadedDocumentFile | undefined,
    @Headers('authorization') authorization?: string,
  ) {
    const tenantId = await this.tenant(authorization, MANAGERS);
    const data = await rethrowAs(
      () => this.papers.upload(tenantId, vehicleId, body?.document_type ?? body?.documentType, file),
      [
        on(OnboardingValidationError, (e) => new BadRequestException({ message: e.message, field: e.field })),
        on(InvalidDocumentFileError, (e) => new BadRequestException(e.message)),
      ],
    );
    return { status: true, message: data.check.message, data };
  }

  private async tenant(header: string | undefined, roles: Role[]): Promise<string> {
    const actor = header?.startsWith('Bearer ') ? this.tokens.resolveAccessToken(header.slice(7)) : null;
    if (!actor?.tenantId || actor.tenantId === SYSTEM_TENANT_ID) throw new UnauthorizedException('Tenant authorization required');
    const user = await this.users.findById(actor.id);
    if (!user || user.tenantId !== actor.tenantId || user.accountStatus !== 'enabled') throw new UnauthorizedException('Tenant authorization required');
    if (!roles.includes(normalizeRole(user.role) as Role)) throw new ForbiddenException('You cannot manage vehicle papers');
    return actor.tenantId;
  }
}
