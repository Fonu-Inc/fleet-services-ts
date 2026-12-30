import { COMMAND_PURPOSES } from '@shared/devices';
import {
  Body, Controller, Delete, Get, Headers, Inject, Param, ParseIntPipe, Patch, Post, Query, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { uploadLimits } from '@shared/http';
import type { UploadedDocumentFile } from './contexts/onboarding/domain/onboarding-document-file';
import { INSTALLER_STATUSES } from './contexts/installation/domain/installer';
import { PARTNER_MODEL_STATUSES } from './contexts/device-partner/domain/device-partner';
import { PARTNER_DEVICE_STATUSES, PARTNER_UNIT_STATES } from './contexts/device-partner/infrastructure/device-partner.repository';
import {
  PartnerPortalUseCases, parseConfirmedNewModels, type PartnerInstallerInviteInput, type PartnerModelInput,
} from './contexts/device-partner/application/partner-portal.use-cases';
import { PartnerDeviceRequestsUseCases } from './contexts/device-partner/application/partner-device-requests.use-cases';
import { bearer, jobStatusFilter, numeric, ok } from './installation-http';
import type { JobSort } from './contexts/installation/domain/installation-job.reader';
import { mapped, oneOf } from './device-partner-http';

const JOB_SORTS: readonly JobSort[] = ['newest', 'scheduled', 'completion'];
const TENANT_TYPES = ['enterprise', 'owner_operator'] as const;
const FILE_BODY = { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } };
const CONFIRMED_NEW = { type: 'string', description: 'JSON list of { manufacturer, model } the partner confirmed are new models, not the similar saved one' };
const RESTOCK_PREVIEW_BODY = { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, confirmedNewModels: CONFIRMED_NEW } } };
const RESTOCK_CSV_BODY = { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, fingerprint: { type: 'string' }, confirmedNewModels: CONFIRMED_NEW } } };

/**
 * The device partner's side of the installer portal. Until the partner's KYC
 * is verified only Get Started, Profile and KYC answer; the rest answer 404.
 */
@ApiTags('Device partner portal')
@ApiBearerAuth()
@Portals('installer')
@Controller('installer/partner')
export class PartnerPortalController {
  constructor(
    @Inject(PartnerPortalUseCases) private readonly portal: PartnerPortalUseCases,
    @Inject(PartnerDeviceRequestsUseCases) private readonly deviceRequests: PartnerDeviceRequestsUseCases,
  ) {}

  @Get('get-started')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Setup progress: KYC, an approved model, an active installer' })
  async getStarted(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.getStarted(bearer(authorization))));
  }

  @Get('profile')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Company profile, support contacts, logo and branding' })
  async profile(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.profile(bearer(authorization))));
  }

  @Patch('profile')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Update supportEmail, supportPhone, address, state, city, lga or branding (primaryColor, secondaryColor, accentColor as #RRGGBB)' })
  async updateProfile(@Body() body: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.updateProfile(bearer(authorization), body ?? {})), 'Profile updated');
  }

  @Post('profile/logo')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Upload the company logo: JPG, PNG or WebP up to 2 MB' })
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  @UseInterceptors(FileInterceptor('file', uploadLimits(2 * 1024 * 1024)))
  async uploadLogo(@UploadedFile() file?: UploadedDocumentFile, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.uploadLogo(bearer(authorization), file)), 'Logo updated');
  }

  @Get('kyc')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Company KYC details, documents and status' })
  async kyc(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.kycView(bearer(authorization))));
  }

  @Patch('kyc')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Save KYC details: companyName, contactName, companyEmail, companyPhone, address, state, city, cacNumber, tin' })
  async saveKyc(@Body() body: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.saveKyc(bearer(authorization), body ?? {})), 'KYC saved');
  }

  @Post('kyc/documents/:type')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Upload certificate_of_incorporation, proof_of_address, contact_id or tin_certificate: PDF, JPG or PNG up to 5 MB' })
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  @UseInterceptors(FileInterceptor('file', uploadLimits(5 * 1024 * 1024)))
  async uploadKyc(@Param('type') type: string, @UploadedFile() file?: UploadedDocumentFile, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.uploadKyc(bearer(authorization), type, file)), 'Document uploaded');
  }

  @Get('kyc/documents/:type')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'A short-lived link to an uploaded KYC document' })
  async kycDocument(@Param('type') type: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.kycDocument(bearer(authorization), type)));
  }

  @Post('kyc/liveness/session')
  @OnResource('installer.profile')
  @ApiOperation({
    summary: 'Start the contact person liveness check',
    description: 'Opens a liveness session with the KYC provider that leads right now and returns what its widget needs: launch.provider is "dojah" (appId, publicKey, widgetId, referenceId) or "qoreid" (token, customerReference, productCode). Call it on every start: after a provider switch the next start gets the new provider. status "passed" with launch null means nothing is left to do. Save the ID type and number first; changing either later asks for the check again. 503 { code: "kyc_unavailable" } when no provider can serve it.',
  })
  async openLiveness(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.openKycLiveness(bearer(authorization))), 'Liveness session ready');
  }

  @Get('kyc/liveness')
  @OnResource('installer.profile')
  @ApiOperation({
    summary: 'Liveness result: { status, provider, reason, livenessScore, matchScore, updatedAt }',
    description: 'status is none, pending, passed, review (can be submitted, but an admin decides), failed or abandoned, decided only by the provider\'s signed webhook or lookup. A pending check is asked of its provider first where the provider can be asked.',
  })
  async liveness(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.kycLiveness(bearer(authorization))));
  }

  @Post('kyc/submit')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Submit company KYC for verification; 400 { field: "liveness" } until the contact person passed the liveness check' })
  async submitKyc(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.submitKyc(bearer(authorization))), 'KYC submitted');
  }

  @Get('dashboard')
  @OnResource('installer.jobs')
  @ApiOperation({ summary: 'Counters and alerts: installers, models, stock, active jobs, waitlist' })
  async dashboard(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.dashboard(bearer(authorization))));
  }

  @Get('installers')
  @OnResource('installer.team')
  @ApiOperation({ summary: "The partner's installers with KYC status" })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'status', required: false, enum: INSTALLER_STATUSES })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async installers(
    @Query('search') search?: string, @Query('status') status?: string, @Query('page') page?: string, @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const query = { search, status: oneOf('status', status, INSTALLER_STATUSES), page: numeric(page), limit: numeric(limit) };
    return ok(await mapped(() => this.portal.listInstallers(bearer(authorization), query)));
  }

  @Get('installer-reports')
  @OnResource('installer.team')
  @ApiOperation({ summary: 'Reports Fonu sent about the partner installers, newest first' })
  @ApiQuery({ name: 'installerId', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async installerReports(
    @Query('installerId') installerId?: string, @Query('page') page?: string, @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const query = { installerId: installerId || undefined, page: numeric(page), limit: numeric(limit) };
    return ok(await mapped(() => this.portal.listInstallerReports(bearer(authorization), query)));
  }

  @Post('installer-reports/:id/acknowledge')
  @OnResource('installer.team')
  @ApiOperation({ summary: 'Acknowledge a report about one of the partner installers; 404 for any other report' })
  async acknowledgeInstallerReport(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.acknowledgeInstallerReport(bearer(authorization), id)), 'Report acknowledged');
  }

  @Post('installers')
  @OnResource('installer.team')
  @ApiOperation({
    summary: 'Invite an installer: firstName, optional middleName, lastName, email, phoneNumber, and required capabilities, '
      + 'workingDays (mon..sun) and timeSlots (08:00-10:00 .. 16:00-18:00), the lists installer KYC uses',
  })
  async invite(@Body() body: PartnerInstallerInviteInput, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.inviteInstaller(bearer(authorization), body ?? {})), 'Installer invited');
  }

  @Get('installers/:id')
  @OnResource('installer.team')
  @ApiOperation({ summary: 'One of the partner installers with their KYC' })
  async installer(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.getInstaller(bearer(authorization), id)));
  }

  @Patch('installers/:id')
  @OnResource('installer.team')
  @ApiOperation({ summary: "Change an installer's workingDays (mon..sun) or timeSlots (08:00-10:00 .. 16:00-18:00); automatic assignment follows them" })
  async updateInstaller(
    @Param('id') id: string, @Body() body: { workingDays?: unknown; timeSlots?: unknown }, @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.portal.updateInstallerSchedule(bearer(authorization), id, body ?? {})), 'Installer updated');
  }

  @Post('installers/:id/suspend')
  @OnResource('installer.team')
  @ApiOperation({ summary: 'Suspend an installer' })
  async suspend(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.suspendInstaller(bearer(authorization), id)), 'Installer suspended');
  }

  @Post('installers/:id/reactivate')
  @OnResource('installer.team')
  @ApiOperation({ summary: 'Reactivate a suspended installer' })
  async reactivate(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.reactivateInstaller(bearer(authorization), id)), 'Installer reactivated');
  }

  @Post('installers/:id/resend-invite')
  @OnResource('installer.team')
  @ApiOperation({ summary: 'Send a new invite link to an invited installer' })
  async resend(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.resendInstallerInvite(bearer(authorization), id)), 'Invite resent');
  }

  @Get('models')
  @OnResource('installer.models')
  @ApiOperation({
    summary: "The partner's device models with units available",
    description: 'data.items[] carry commands [{name, command, purpose}], missingRequiredPurposes and platformValues [{key, label, unit, value, recommended, min, max, overridden}]; data.platformDefaults lists the recommended values for a new model.',
  })
  @ApiQuery({ name: 'status', required: false, enum: PARTNER_MODEL_STATUSES })
  async models(@Query('status') status?: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.listModels(bearer(authorization), oneOf('status', status, PARTNER_MODEL_STATUSES))));
  }

  @Post('models')
  @OnResource('installer.models')
  @ApiOperation({
    summary: 'Add a model for approval: brand, manufacturer, model, deviceType, features, wiringNotes, commands, setupSequence',
    description: `commands[] are {name, command, purpose}. purpose is one of ${COMMAND_PURPOSES.join(', ')}; left out, it is inferred from the command. Admin approves only once server_setup, reporting_interval and heartbeat each have a command. Placeholders the platform fills: {server_address}, {server_port}, {imei}, {password} (only when an SMS password is set), {interval_moving}, {interval_parked}, {heartbeat_minutes}, {apn}.`,
  })
  async createModel(@Body() body: PartnerModelInput, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.createModel(bearer(authorization), body ?? {})), 'Model sent for approval');
  }

  @Get('models/:id')
  @OnResource('installer.models')
  @ApiOperation({ summary: 'One model with short-lived photo links' })
  async model(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.getModel(bearer(authorization), id)));
  }

  @Patch('models/:id')
  @OnResource('installer.models')
  @ApiOperation({ summary: 'Edit a model. Approved models only take wiringNotes, commands ({name, command, purpose}) and setupSequence.' })
  async updateModel(@Param('id') id: string, @Body() body: PartnerModelInput, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.updateModel(bearer(authorization), id, body ?? {})), 'Model updated');
  }

  @Post('models/:id/photos')
  @OnResource('installer.models')
  @ApiOperation({ summary: 'Add a model photo: JPG, PNG or WebP up to 5 MB, six at most' })
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  @UseInterceptors(FileInterceptor('file', uploadLimits(5 * 1024 * 1024)))
  async addPhoto(@Param('id') id: string, @UploadedFile() file?: UploadedDocumentFile, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.uploadModelPhoto(bearer(authorization), id, file)), 'Photo added');
  }

  @Delete('models/:id/photos/:index')
  @OnResource('installer.models')
  @ApiOperation({ summary: 'Remove a model photo by its position' })
  async removePhoto(@Param('id') id: string, @Param('index', ParseIntPipe) index: number, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.removeModelPhoto(bearer(authorization), id, index)), 'Photo removed');
  }

  @Get('stock')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Units per model: pending approval, available, held for an offer, deployed' })
  async stock(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.stock(bearer(authorization))));
  }

  @Get('stock/units')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Individual units' })
  @ApiQuery({ name: 'state', required: false, enum: PARTNER_UNIT_STATES })
  @ApiQuery({ name: 'modelId', required: false })
  @ApiQuery({ name: 'deviceType', required: false, description: "The model's device type, exact match ignoring case" })
  @ApiQuery({ name: 'search', required: false, description: 'IMEI, brand, manufacturer or model' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async units(
    @Query('state') state?: string, @Query('modelId') modelId?: string, @Query('search') search?: string,
    @Query('page') page?: string, @Query('limit') limit?: string, @Headers('authorization') authorization?: string,
    @Query('deviceType') deviceType?: string,
  ) {
    const query = { state: oneOf('state', state, PARTNER_UNIT_STATES), modelId, deviceType: deviceType || undefined, search, page: numeric(page), limit: numeric(limit) };
    return ok(await mapped(() => this.portal.units(bearer(authorization), query)));
  }

  @Post('stock')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Add units of approved models to stock: rows of { modelId, imei }. Good rows are saved; bad ones come back in rejected.' })
  async restock(@Body() body: { rows?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.addRestock(bearer(authorization), body?.rows)), 'Units added to stock');
  }

  @Post('stock/csv/preview')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Preview a stock CSV (manufacturer or Brand, model, imei or IMEI Number; optional for a new model: Type, Heartbeat command, Reporting command, APN command, Server command, Wiring notes): units per model, stock before and after, and the rows that would be left out. Saves nothing.' })
  @ApiConsumes('multipart/form-data')
  @ApiBody(RESTOCK_PREVIEW_BODY)
  @UseInterceptors(FileInterceptor('file', uploadLimits(2 * 1024 * 1024)))
  async previewRestockCsv(
    @UploadedFile() file?: UploadedDocumentFile, @Body() body?: { confirmedNewModels?: unknown }, @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.portal.previewRestockCsv(bearer(authorization), file, parseConfirmedNewModels(body?.confirmedNewModels))));
  }

  @Post('stock/csv')
  @OnResource('installer.stock')
  @ApiOperation({ summary: "Add units as CSV with the preview's columns. A model not yet added is created from its rows' details and waits for approval; its units go on sale once approved. Good rows are saved; bad ones come back in rejected. Send the preview's fingerprint to refuse a file whose result changed since." })
  @ApiConsumes('multipart/form-data')
  @ApiBody(RESTOCK_CSV_BODY)
  @UseInterceptors(FileInterceptor('file', uploadLimits(2 * 1024 * 1024)))
  async restockCsv(
    @UploadedFile() file?: UploadedDocumentFile, @Body() body?: { fingerprint?: unknown; confirmedNewModels?: unknown },
    @Headers('authorization') authorization?: string,
  ) {
    const fingerprint = typeof body?.fingerprint === 'string' && body.fingerprint ? body.fingerprint : undefined;
    return ok(await mapped(() => this.portal.addRestockCsv(bearer(authorization), file, fingerprint, parseConfirmedNewModels(body?.confirmedNewModels))), 'Units added to stock');
  }

  @Get('waitlist')
  @OnResource('installer.stock')
  @ApiOperation({ summary: "The platform waitlist for the partner's approved models, as Platform Admin sees it" })
  async waitlist(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.waitlistView(bearer(authorization))));
  }

  @Get('devices')
  @OnResource('installer.devices')
  @ApiOperation({
    summary: 'Units with customers, and paid units whose automatic move to the customer failed (status failed)',
    description: 'active: reported within the heartbeat window; inactive: silent, faulty or decommissioned. summary counts every status; tenants lists the customers for the filter.',
  })
  @ApiQuery({ name: 'modelId', required: false })
  @ApiQuery({ name: 'search', required: false, description: 'IMEI, customer, manufacturer or model' })
  @ApiQuery({ name: 'status', required: false, enum: PARTNER_DEVICE_STATUSES })
  @ApiQuery({ name: 'tenantId', required: false })
  @ApiQuery({ name: 'seenWithinDays', required: false, description: 'Reported within this many days' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async devices(@Query() q: Record<string, string | undefined>, @Headers('authorization') authorization?: string) {
    const query = {
      modelId: q.modelId || undefined, search: q.search, status: oneOf('status', q.status, PARTNER_DEVICE_STATUSES),
      tenantId: q.tenantId || undefined, seenWithinDays: numeric(q.seenWithinDays), page: numeric(q.page), limit: numeric(q.limit),
    };
    return ok(await mapped(() => this.portal.assignedDevices(bearer(authorization), query)));
  }

  @Patch('devices/:imei')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Correct firmwareVersion or protocol (tcp, udp) of a unit with a customer' })
  async updateDevice(@Param('imei') imei: string, @Body() body: { firmwareVersion?: unknown; protocol?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.updateDevice(bearer(authorization), imei, body ?? {})), 'Device updated');
  }

  @Post('devices/:imei/suspend')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Suspend a unit with a customer: it stops tracking until reactivated. Optional reason.' })
  async suspendDevice(@Param('imei') imei: string, @Body() body: { reason?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.suspendDevice(bearer(authorization), imei, body?.reason)), 'Device suspended');
  }

  @Post('devices/:imei/reactivate')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Reactivate a suspended unit' })
  async reactivateDevice(@Param('imei') imei: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.reactivateDevice(bearer(authorization), imei)), 'Device reactivated');
  }

  @Post('stock/units/:imei/faulty')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Mark an in-stock unit faulty with a reason; it leaves stock' })
  async markFaulty(@Param('imei') imei: string, @Body() body: { reason?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.markFaulty(bearer(authorization), imei, body?.reason)), 'Device marked faulty');
  }

  @Delete('models/:id')
  @OnResource('installer.models')
  @ApiOperation({ summary: 'Delete a model with no units and no customers waiting for it' })
  async deleteModel(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.deleteModel(bearer(authorization), id)), 'Model deleted');
  }

  @Get('waitlist/:id')
  @OnResource('installer.stock')
  @ApiOperation({ summary: "One waitlist request with its offers and the partner's paid units awaiting manual assignment" })
  async waitlistRequest(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.waitlistRequest(bearer(authorization), id)));
  }

  @Post('waitlist/:id/assign')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'Move paid units whose automatic assignment failed to the customer: { deviceIds }' })
  async assignWaitlist(@Param('id') id: string, @Body() body: { deviceIds?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.assignWaitlistRequest(bearer(authorization), id, body?.deviceIds)), 'Devices assigned');
  }

  @Get('orders')
  @OnResource('installer.stock')
  @ApiOperation({
    summary: 'Paid device orders filled with this partner\'s units, with those units only',
    description: 'Only orders holding this partner\'s units: state=paid, kept for old callers, lists none. status=new|in_progress|finished|transfer_failed; page, limit (25, max 100). '
      + 'Returns { orders, total, page, limit }. Each unit gives lock none|set_out|being_fitted|fitted, swappable, and its installation or null.',
  })
  async listOrders(
    @Query('state') state?: string, @Query('status') status?: string, @Query('page') page?: string, @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.deviceRequests.orders(bearer(authorization), {
      state: oneOf('state', state, ['allocated', 'paid'] as const),
      status: oneOf('status', status, ['new', 'in_progress', 'finished', 'transfer_failed'] as const), page, limit,
    })));
  }

  @Get('orders/:id/units/:deviceId/replacements')
  @OnResource('installer.stock')
  @ApiOperation({ summary: 'This partner\'s free units of the same model that can replace the unit, oldest first; q matches the IMEI\'s last digits: { units: [{ deviceId, imei, addedAt }], total, page, limit }' })
  async listReplacements(
    @Param('id') id: string, @Param('deviceId') deviceId: string, @Query('q') q?: string, @Query('page') page?: string, @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.deviceRequests.replacements(bearer(authorization), id, deviceId, { q, page, limit })));
  }

  @Post('orders/:id/units/:deviceId/swap')
  @OnResource('installer.stock')
  @ApiOperation({
    summary: 'Swap the unit for another free unit of this partner of the same model: { replacementDeviceId, reason? }; returns the order as in the list. The old unit goes back to this partner\'s free stock. 409 INSTALLATION_STARTED { lock } once the installer sets out, UNIT_ALREADY_SWAPPED, REPLACEMENT_UNAVAILABLE when the unit was just taken; 422 INVALID_REPLACEMENT when it is not one of this partner\'s units of the model.',
  })
  async swapUnit(
    @Param('id') id: string, @Param('deviceId') deviceId: string, @Body() body: { replacementDeviceId?: unknown; reason?: unknown },
    @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.deviceRequests.swap(bearer(authorization), id, deviceId, body ?? {})), 'Unit swapped');
  }

  @Post('orders/:id/swaps')
  @OnResource('installer.stock')
  @ApiOperation({
    summary: 'Several swaps in one order, all or nothing: { swaps: [{ deviceId, replacementDeviceId }], reason? }; returns the order. On any refusal nothing changed and the error carries { deviceId } naming the unit; codes as for a single swap.',
  })
  async swapUnits(@Param('id') id: string, @Body() body: { swaps?: unknown; reason?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.deviceRequests.swapMany(bearer(authorization), id, body ?? {})), 'Units swapped');
  }

  @Post('orders/:id/resend')
  @OnResource('installer.stock')
  @ApiOperation({
    summary: 'Send the order\'s units to the customer again after the move failed; safe to repeat. Returns the order. 409 TRANSFER_NOT_FAILED before the order is handed over, TRANSFER_REFUSED { deviceIds } when units still did not move; 404 ORDER_NOT_FOUND.',
  })
  async resendOrder(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.deviceRequests.resend(bearer(authorization), id)), 'Units sent again');
  }

  @Get('device-requests')
  @OnResource('installer.stock')
  @ApiOperation({
    summary: 'Customer device requests this partner can fill, with its in-stock units to pick from, and those it already approved with the units held',
  })
  async listDeviceRequests(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.deviceRequests.list(bearer(authorization))));
  }

  @Post('device-requests/:id/approve')
  @OnResource('installer.stock')
  @ApiOperation({
    summary: "Approve with the partner's own units: { imeis, note?, fillRest? }. Holds exactly those units and sends the customer the payment step. With fillRest true, imeis may be empty or partial and the partner's oldest spare units of the model make up the quantity. 409 if another partner took it, a picked unit left stock or there is too little stock.",
  })
  async approveDeviceRequest(
    @Param('id') id: string, @Body() body: { imeis?: unknown; note?: unknown; fillRest?: unknown }, @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.deviceRequests.approve(bearer(authorization), id, body ?? {})), 'Device request approved');
  }

  @Get('installations')
  @OnResource('installer.jobs')
  @ApiOperation({ summary: "Installations on the partner's stock or by its installers. countsByStatus counts every status under the same filters." })
  @ApiQuery({ name: 'status', required: false, description: 'One or more statuses, comma-separated' })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'tenantType', required: false, enum: TENANT_TYPES })
  @ApiQuery({ name: 'scheduledFrom', required: false, description: 'YYYY-MM-DD booked date, inclusive' })
  @ApiQuery({ name: 'scheduledTo', required: false, description: 'YYYY-MM-DD booked date, inclusive' })
  @ApiQuery({ name: 'startedFrom', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'startedTo', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'completedFrom', required: false, description: 'YYYY-MM-DD Lagos day of completion or cancellation, inclusive' })
  @ApiQuery({ name: 'completedTo', required: false, description: 'YYYY-MM-DD Lagos day of completion or cancellation, inclusive' })
  @ApiQuery({ name: 'createdFrom', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'createdTo', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'sort', required: false, enum: JOB_SORTS })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async installations(@Query() q: Record<string, string | undefined>, @Headers('authorization') authorization?: string) {
    const query = {
      statuses: q.status ? q.status.split(',').flatMap((s) => jobStatusFilter(s.trim()) ?? []) : undefined,
      search: q.search,
      tenantType: oneOf('tenantType', q.tenantType, TENANT_TYPES),
      scheduledFrom: q.scheduledFrom, scheduledTo: q.scheduledTo, startedFrom: q.startedFrom, startedTo: q.startedTo,
      completedFrom: q.completedFrom, completedTo: q.completedTo, createdFrom: q.createdFrom, createdTo: q.createdTo,
      sort: oneOf('sort', q.sort, JOB_SORTS),
      page: numeric(q.page),
      limit: numeric(q.limit),
    };
    return ok(await mapped(() => this.portal.installations(bearer(authorization), query)));
  }

  @Post('installations/:id/assign')
  @OnResource('installer.team')
  @ApiOperation({ summary: "Assign or reassign a job on the partner's stock to one of its active, KYC-verified installers: { installerId }. Work already started keeps its installer." })
  async assignInstallation(@Param('id') id: string, @Body() body: { installerId?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.assignInstallation(bearer(authorization), id, body?.installerId)), 'Installer assigned');
  }

  @Get('installations/:id')
  @OnResource('installer.jobs')
  @ApiOperation({ summary: 'One installation' })
  async installation(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.portal.installation(bearer(authorization), id)));
  }
}
