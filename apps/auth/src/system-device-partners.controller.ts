import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Portals, Requires } from '@shared/access';
import {
  DEVICE_PARTNER_STATUSES, PARTNER_MODEL_STATUSES, RESTOCK_STATUSES,
} from './contexts/device-partner/domain/device-partner';
import { KYC_STATUSES, KYC_SUBJECTS } from './contexts/device-partner/domain/kyc';
import {
  AdminDevicePartnersUseCases, type InviteDevicePartnerInput, type UpdateDevicePartnerInput,
} from './contexts/device-partner/application/admin-device-partners.use-cases';
import { bearer, numeric, ok } from './installation-http';
import { isoDate, mapped, oneOf } from './device-partner-http';

type Decision = { approve?: unknown; reason?: unknown };

const KYC_REVIEW_SUBJECTS = [...KYC_SUBJECTS, 'owner_operator' as const, 'enterprise' as const];

/** Platform Admin > Device partners: accounts, KYC review, and the model and restock approval queues. */

// Drafts stay with the partner, so admin cannot filter by them.
const REVIEWED_MODEL_STATUSES = PARTNER_MODEL_STATUSES.filter((s) => s !== 'draft');
@ApiTags('System device partners')
@ApiBearerAuth()
@Portals('admin')
@Controller('system/device-partners')
export class SystemDevicePartnersController {
  constructor(@Inject(AdminDevicePartnersUseCases) private readonly partners: AdminDevicePartnersUseCases) {}

  @Get()
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: 'Device partners with counters' })
  @ApiQuery({ name: 'search', required: false, description: 'Company, contact name or email' })
  @ApiQuery({ name: 'status', required: false, enum: DEVICE_PARTNER_STATUSES })
  @ApiQuery({ name: 'kycStatus', required: false, enum: KYC_STATUSES })
  @ApiQuery({ name: 'dateFrom', required: false, description: 'ISO date or time, on the date added' })
  @ApiQuery({ name: 'dateTo', required: false, description: 'ISO date or time, inclusive' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async list(
    @Query('search') search?: string, @Query('status') status?: string, @Query('page') page?: string, @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
    @Query('kycStatus') kycStatus?: string, @Query('dateFrom') dateFrom?: string, @Query('dateTo') dateTo?: string,
  ) {
    const query = {
      search, status: oneOf('status', status, DEVICE_PARTNER_STATUSES), kycStatus: oneOf('kycStatus', kycStatus, KYC_STATUSES),
      createdFrom: isoDate('dateFrom', dateFrom), createdTo: isoDate('dateTo', dateTo), page: numeric(page), limit: numeric(limit),
    };
    return ok(await mapped(() => this.partners.list(bearer(authorization), query)));
  }

  @Post()
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Invite a device partner: fullName, companyName, email, phoneNumber' })
  async invite(@Body() body: InviteDevicePartnerInput, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.invite(bearer(authorization), body ?? {})), 'Device partner invited');
  }

  @Get('kyc')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: 'Submitted KYC of device partners and installers, newest first, with counts per status. Each row carries its liveness result; a draft whose liveness check failed is listed as failed with the reason' })
  @ApiQuery({ name: 'subjectType', required: false, enum: KYC_REVIEW_SUBJECTS, description: 'owner_operator / enterprise: one row per applicant whose ID card or vehicle licence upload failed or needs a manual review, latest attempt first' })
  @ApiQuery({ name: 'status', required: false, description: `Comma-separated, any of: ${[...KYC_STATUSES, 'failed'].join(', ')}. failed: rejected by the registry checks` })
  @ApiQuery({ name: 'search', required: false, description: 'Name, company or email' })
  @ApiQuery({ name: 'subjectId', required: false, description: "One applicant's row by application id, e.g. to open it from the application page" })
  @ApiQuery({ name: 'dateFrom', required: false, description: 'ISO date or time, on the submission date' })
  @ApiQuery({ name: 'dateTo', required: false, description: 'ISO date or time, inclusive' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async kycSubmissions(
    @Query('subjectType') subjectType?: string, @Query('status') status?: string, @Query('search') search?: string,
    @Query('page') page?: string, @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
    @Query('dateFrom') dateFrom?: string, @Query('dateTo') dateTo?: string,
    @Query('subjectId') subjectId?: string,
  ) {
    const statuses = (status ?? '').split(',').map((s) => s.trim()).filter(Boolean)
      .map((s) => oneOf('status', s, [...KYC_STATUSES, 'failed' as const])!);
    const query = {
      subjectType: oneOf('subjectType', subjectType, KYC_REVIEW_SUBJECTS),
      subjectId: subjectId?.trim() || undefined,
      statuses,
      from: isoDate('dateFrom', dateFrom),
      to: isoDate('dateTo', dateTo),
      q: search,
      page: numeric(page),
      limit: numeric(limit),
    };
    return ok(await mapped(() => this.partners.kycSubmissions(bearer(authorization), query)));
  }

  @Get('kyc/owner-operators/checks/:id/file')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: 'A short-lived link to the ID card one owner-operator upload attempt sent' })
  async ownerOperatorIdCheckFile(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.ownerOperatorIdCheckFile(bearer(authorization), id)));
  }

  @Post('kyc/owner-operators/:id/verify')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Let an owner operator whose latest ID card attempt failed or awaits review continue with it; :id is that attempt (ownerOperator.latestCheckId)' })
  async verifyOwnerOperatorIdCheck(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.verifyOwnerOperatorIdCheck(bearer(authorization), id)), 'ID card verified');
  }

  @Get('kyc/applicants/vehicle-checks/:id/file')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: 'A short-lived link to the vehicle licence one upload attempt sent' })
  async vehicleCheckFile(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.vehicleCheckFile(bearer(authorization), id)));
  }

  @Post('kyc/applicants/vehicle-checks/:id/verify')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: "Let an applicant whose vehicle's latest licence attempt failed or awaits review continue with it; :id is that attempt (vehicles[].latestCheckId)" })
  async verifyVehicleCheck(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.verifyVehicleCheck(bearer(authorization), id)), 'Vehicle licence verified');
  }

  @Get('models')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: 'Partner device models, waiting for review first when filtered' })
  @ApiQuery({ name: 'status', required: false, enum: REVIEWED_MODEL_STATUSES })
  async models(@Query('status') status?: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.models(bearer(authorization), oneOf('status', status, REVIEWED_MODEL_STATUSES))));
  }

  @Get('models/:id')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: 'One partner device model, with links to its photos' })
  async model(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.model(bearer(authorization), id)));
  }

  @Post('models/:id/approve')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Approve a partner model and link it to the platform catalog' })
  async approveModel(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.approveModel(bearer(authorization), id)), 'Model approved');
  }

  @Post('models/:id/reject')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Reject a partner model: reason' })
  async rejectModel(@Param('id') id: string, @Body() body: { reason?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.rejectModel(bearer(authorization), id, body?.reason)), 'Model rejected');
  }

  @Get('restocks')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: 'Partner units sent for approval' })
  @ApiQuery({ name: 'status', required: false, enum: RESTOCK_STATUSES })
  async restocks(@Query('status') status?: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.restocks(bearer(authorization), oneOf('status', status, RESTOCK_STATUSES))));
  }

  @Post('restocks/approve')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Approve partner units: ids. They join platform stock and waitlisted requests can claim them.' })
  async approveRestocks(@Body() body: { ids?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.approveRestocks(bearer(authorization), body?.ids)), 'Units approved');
  }

  @Post('restocks/reject')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Reject partner units: ids, reason' })
  async rejectRestocks(@Body() body: { ids?: unknown; reason?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.rejectRestocks(bearer(authorization), body?.ids, body?.reason)), 'Units rejected');
  }

  @Get('installers/:id/kyc')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: "An installer's KYC" })
  async installerKyc(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.installerKyc(bearer(authorization), id)));
  }

  @Get('installers/:id/kyc/documents/:type')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: "A short-lived link to an installer's KYC document" })
  async installerKycDocument(@Param('id') id: string, @Param('type') type: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.kycDocument(bearer(authorization), 'installer', id, type)));
  }

  @Post('installers/:id/kyc/decision')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Decide an installer KYC sent to manual review: approve, reason when rejecting' })
  async decideInstallerKyc(@Param('id') id: string, @Body() body: Decision, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.decideKyc(bearer(authorization), 'installer', id, body?.approve === true, body?.reason)));
  }

  @Get(':id')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: 'One device partner with its KYC' })
  async get(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.get(bearer(authorization), id)));
  }

  @Patch(':id')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Edit a device partner: fullName, companyName, phoneNumber, and email while the invite is unaccepted' })
  async update(@Param('id') id: string, @Body() body: UpdateDevicePartnerInput, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.update(bearer(authorization), id, body ?? {})), 'Device partner updated');
  }

  @Post(':id/suspend')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Suspend a device partner and end its sessions' })
  async suspend(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.suspend(bearer(authorization), id)), 'Device partner suspended');
  }

  @Post(':id/reactivate')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Reactivate a suspended device partner' })
  async reactivate(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.reactivate(bearer(authorization), id)), 'Device partner reactivated');
  }

  @Post(':id/terminate')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Terminate a device partner for good: ends its sessions; it cannot be reactivated' })
  async terminate(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.terminate(bearer(authorization), id)), 'Device partner terminated');
  }

  @Post(':id/resend-invite')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Send a new invite link to an invited partner' })
  async resendInvite(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.resendInvite(bearer(authorization), id)), 'Invite resent');
  }

  @Get(':id/kyc/documents/:type')
  @Requires('admin.device_partners.read')
  @ApiOperation({ summary: "A short-lived link to a partner's KYC document" })
  async kycDocument(@Param('id') id: string, @Param('type') type: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.kycDocument(bearer(authorization), 'partner', id, type)));
  }

  @Post(':id/kyc/decision')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: 'Decide a partner KYC sent to manual review: approve, reason when rejecting' })
  async decideKyc(@Param('id') id: string, @Body() body: Decision, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.decideKyc(bearer(authorization), 'partner', id, body?.approve === true, body?.reason)));
  }
}
