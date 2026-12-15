import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import {
  Res,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  BadRequestException,
  ConflictException,
  Inject,
  Headers,
  StreamableFile,
  Patch,
  Query,
} from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiProduces,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import {
  AssignSystemDeviceSetupRequestUseCase,
  DeviceSetupRequestNotReadyError,
  DeviceSetupRequestOutOfStockError,
} from './assign-system-device-setup-request.use-case';
import {
  ConfirmSystemDeviceSetupPaymentUseCase,
  DeviceSetupRequestNotAwaitingPaymentError,
} from './confirm-system-device-setup-payment.use-case';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { SystemDeviceSetupRequestsResponse, SystemDeviceSetupRequestDetailResponse } from './dto/auth.schema';
import {
  ApproveDeviceSetupRequestDto,
  AssignDeviceSetupRequestDto,
  ConfirmDeviceSetupPaymentDto,
  RejectDeviceSetupRequestDto,
} from './dto/device-setup.dto';
import { DeviceSetupRequestUnpricedError } from '@auth/device-stock/application/services/device-setup-request-pricing.service';
import { InstallerNotFoundError, InstallerStateError } from './contexts/installation/domain/installer';
import { ExportSystemDeviceSetupRequestsUseCase } from './export-system-device-setup-requests.use-case';
import { DeviceSetupRequestNotFoundError, GetSystemDeviceSetupRequestUseCase } from './get-system-device-setup-request.use-case';
import { ListSystemDeviceSetupRequestsUseCase } from './list-system-device-setup-requests.use-case';
import {
  ApproveSystemDeviceSetupRequestUseCase,
  DeviceSetupRejectionReasonRequiredError,
  DeviceSetupRequestAlreadyDecidedError,
  DeviceSetupRequestPartnerCanFillError,
  GetSystemDeviceSetupSummaryUseCase,
  RejectSystemDeviceSetupRequestUseCase,
} from './decide-system-device-setup-request.use-cases';
import { Portals, OnResource } from '@shared/access';
import { DEVICE_SETUP_REQUEST_STATUSES } from '@shared/devices';
import { on, rethrowAs } from '@shared/errors';

const deviceSetupRules = [
  ...accessTokenRules,
  on(DeviceSetupRequestNotFoundError, (e) => new NotFoundException(e.message)),
  on(InstallerNotFoundError, (e) => new NotFoundException(e.message)),
  on(DeviceSetupRequestUnpricedError, (e) =>
    e.code ? new ConflictException({ message: e.message, code: e.code }) : new ConflictException(e.message),
  ),
  on(InstallerStateError, (e) => new ConflictException(e.message)),
  on(DeviceSetupRequestOutOfStockError, (e) => new ConflictException(e.message)),
  on(DeviceSetupRequestAlreadyDecidedError, (e) => new BadRequestException(e.message)),
  on(DeviceSetupRequestPartnerCanFillError, (e) => new ConflictException(e.message)),
  on(DeviceSetupRejectionReasonRequiredError, (e) => new BadRequestException(e.message)),
  on(DeviceSetupRequestNotReadyError, (e) => new BadRequestException(e.message)),
  on(DeviceSetupRequestNotAwaitingPaymentError, (e) => new BadRequestException(e.message)),
];

@ApiTags('System Support')
// Device setup routes carry their own resource: order management reads them without the ticket queue.
@Portals('admin')
@OnResource('admin.support')
@Controller('system/support')
export class SystemDeviceSetupController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(ListSystemDeviceSetupRequestsUseCase) private readonly listSystemDeviceSetupRequestsUseCase: ListSystemDeviceSetupRequestsUseCase,
    @Inject(ExportSystemDeviceSetupRequestsUseCase) private readonly exportSystemDeviceSetupRequestsUseCase: ExportSystemDeviceSetupRequestsUseCase,
    @Inject(GetSystemDeviceSetupRequestUseCase) private readonly getSystemDeviceSetupRequestUseCase: GetSystemDeviceSetupRequestUseCase,
    @Inject(AssignSystemDeviceSetupRequestUseCase) private readonly assignSystemDeviceSetupRequestUseCase: AssignSystemDeviceSetupRequestUseCase,
    @Inject(RejectSystemDeviceSetupRequestUseCase) private readonly rejectSystemDeviceSetupRequestUseCase: RejectSystemDeviceSetupRequestUseCase,
    @Inject(ApproveSystemDeviceSetupRequestUseCase) private readonly approveSystemDeviceSetupRequestUseCase: ApproveSystemDeviceSetupRequestUseCase,
    @Inject(GetSystemDeviceSetupSummaryUseCase) private readonly getSystemDeviceSetupSummaryUseCase: GetSystemDeviceSetupSummaryUseCase,
    @Inject(ConfirmSystemDeviceSetupPaymentUseCase) private readonly confirmSystemDeviceSetupPaymentUseCase: ConfirmSystemDeviceSetupPaymentUseCase,
    @Inject(DeviceStockWaitlistRepository) private readonly stockWaitlist?: DeviceStockWaitlistRepository,
  ) {
    super(activityLogService);
  }

  @OnResource('admin.device_requests')
  @Get('device-setup')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List device setup requests' })
  @ApiQuery({ name: 'status', required: false, enum: DEVICE_SETUP_REQUEST_STATUSES })
  @ApiQuery({ name: 'search', required: false, type: String, description: 'Matches DVR reference, organisation, email, manufacturer, model or tenant' })
  @ApiQuery({ name: 'manufacturer', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String, description: 'ISO date lower bound on createdAt' })
  @ApiQuery({ name: 'dateTo', required: false, type: String, description: 'ISO date upper bound on createdAt' })
  @ApiOkResponse({ type: SystemDeviceSetupRequestsResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async listSystemDeviceSetupRequests(
    @Headers('authorization') authorization: string | undefined,
    @Query('status') status: string | undefined,
    @Query('search') search: string | undefined,
    @Query('manufacturer') manufacturer: string | undefined,
    @Query('dateFrom') dateFrom: string | undefined,
    @Query('dateTo') dateTo: string | undefined,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.listSystemDeviceSetupRequestsUseCase.execute(accessToken, {
      status,
      search,
      manufacturer,
      dateFrom,
      dateTo,
    }));
  }

  @OnResource('admin.device_requests')
  @Get('device-setup/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export device setup requests as CSV' })
  @ApiQuery({ name: 'status', required: false, enum: DEVICE_SETUP_REQUEST_STATUSES })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'manufacturer', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV export', schema: { type: 'string', format: 'binary' } })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async exportSystemDeviceSetupRequests(
    @Headers('authorization') authorization: string | undefined,
    @Query('status') status: string | undefined,
    @Query('search') search: string | undefined,
    @Query('manufacturer') manufacturer: string | undefined,
    @Query('dateFrom') dateFrom: string | undefined,
    @Query('dateTo') dateTo: string | undefined,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const exported = await this.exportSystemDeviceSetupRequestsUseCase.execute(accessToken, {
        status,
        search,
        manufacturer,
        dateFrom,
        dateTo,
      });
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return new StreamableFile(Buffer.from(exported.csv, 'utf8'));
    });
  }

  // Declared AFTER the literal device-setup/export route so :requestId cannot
  // swallow `export`.

  @OnResource('admin.device_requests')
  @Get('device-setup/summary')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Device request approval counters',
    description: 'pendingApproval counts under_review; awaitingPayment counts awaiting_payment; approved counts awaiting_payment through completed; rejected; devicesRequested sums quantities.',
  })
  @ApiOkResponse({ description: 'Approval queue counters' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view device setup requests' })
  async getSystemDeviceSetupSummary(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(() => this.getSystemDeviceSetupSummaryUseCase.execute(accessToken), deviceSetupRules);
  }

  @OnResource('admin.device_requests')
  @Get('device-setup/:requestId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get device setup request detail' })
  @ApiOkResponse({ type: SystemDeviceSetupRequestDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  @ApiNotFoundResponse({ description: 'Device setup request not found' })
  async getSystemDeviceSetupRequest(
    @Param('requestId') requestId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(() => this.getSystemDeviceSetupRequestUseCase.execute(accessToken, requestId), deviceSetupRules);
  }

  @OnResource('admin.device_requests')
  @Patch('device-setup/:requestId/assign')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Assign a device setup request to an installer',
    description: 'Starts installation: ready_for_installation → installation_in_progress, assignedTo set to the installer. The installer completes it from the installer portal.',
  })
  @ApiOkResponse({ type: SystemDeviceSetupRequestDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to assign device setup requests' })
  @ApiNotFoundResponse({ description: 'Device setup request not found, or "Installer not found"' })
  @ApiBadRequestResponse({ description: 'installerId missing, or the request is not ready for installation' })
  @ApiConflictResponse({ description: 'The installer is not active or there is not enough available stock' })
  async assignSystemDeviceSetupRequest(
    @Param('requestId') requestId: string,
    @Body(BodyOrDataPipe) payload: AssignDeviceSetupRequestDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (!payload?.installerId?.trim()) throw new BadRequestException('installerId is required');
    return rethrowAs(async () => {
      const result = await this.assignSystemDeviceSetupRequestUseCase.execute(accessToken, requestId, payload.installerId);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device_setup.assigned',
        entityType: 'device_setup_request',
        entityId: requestId,
        summary: 'Device setup request assigned',
        metadata: { installerId: payload.installerId },
      });
      return result;
    }, deviceSetupRules);
  }

  @OnResource('admin.device_requests')
  @Patch('device-setup/:requestId/approve')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Approve a device setup request',
    description: 'Approves an under_review request, holds available units from the reviewed selection, and prices only the reserved quantity. Provider-verified payment and paid devices are required before assigning an installer.',
  })
  @ApiOkResponse({ type: SystemDeviceSetupRequestDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to approve device setup requests' })
  @ApiNotFoundResponse({ description: 'Device setup request not found' })
  @ApiBadRequestResponse({ description: 'The request has already been decided' })
  @ApiConflictResponse({ description: '"This device request cannot be priced: <reason>", e.g. the tenant has no active licence plan. Nothing is approved.' })
  async approveSystemDeviceSetupRequest(
    @Param('requestId') requestId: string,
    @Body(BodyOrDataPipe) payload: ApproveDeviceSetupRequestDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (await this.stockWaitlist?.managed(requestId)) {
      throw new ConflictException('Manage offers, payment and assignment for this request in Stock Waitlist');
    }
    return rethrowAs(async () => {
      const result = await this.approveSystemDeviceSetupRequestUseCase.execute(
        accessToken,
        requestId,
        payload?.note,
        payload?.m2mPlanCode,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device_setup.approved',
        entityType: 'device_setup_request',
        entityId: requestId,
        summary: 'Device setup request approved',
        metadata: payload?.m2mPlanCode ? { m2mPlanCode: payload.m2mPlanCode } : undefined,
      });
      return result;
    }, deviceSetupRules);
  }

  @OnResource('admin.device_requests')
  @Patch('device-setup/:requestId/verify-payment')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Recheck a device request payment with the payment provider' })
  async verifySystemDeviceSetupPayment(@Param('requestId') requestId: string, @Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(() => this.confirmSystemDeviceSetupPaymentUseCase.verify(accessToken, requestId), deviceSetupRules);
  }

  @OnResource('admin.device_requests')
  @Patch('device-setup/:requestId/confirm-payment')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Confirm payment for a device setup request',
    description: 'Records that the tenant has paid, confirmed manually by a platform admin: awaiting_payment → ready_for_installation.',
  })
  @ApiOkResponse({ type: SystemDeviceSetupRequestDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to confirm device request payments' })
  @ApiNotFoundResponse({ description: 'Device setup request not found' })
  @ApiBadRequestResponse({ description: 'The request is not awaiting payment' })
  async confirmSystemDeviceSetupPayment(
    @Param('requestId') requestId: string,
    @Body(BodyOrDataPipe) payload: ConfirmDeviceSetupPaymentDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (await this.stockWaitlist?.managed(requestId)) {
      throw new ConflictException('Manage offers, payment and assignment for this request in Stock Waitlist');
    }
    return rethrowAs(async () => {
      const result = await this.confirmSystemDeviceSetupPaymentUseCase.execute(accessToken, requestId, payload?.note);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device_setup.payment_confirmed',
        entityType: 'device_setup_request',
        entityId: requestId,
        summary: 'Device setup request payment confirmed',
      });
      return result;
    }, deviceSetupRules);
  }

  @OnResource('admin.device_requests')
  @Patch('device-setup/:requestId/reject')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reject device setup request with a reason' })
  @ApiOkResponse({ type: SystemDeviceSetupRequestDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to reject device setup requests' })
  @ApiNotFoundResponse({ description: 'Device setup request not found' })
  @ApiBadRequestResponse({ description: 'Missing rejection reason' })
  async rejectSystemDeviceSetupRequest(
    @Param('requestId') requestId: string,
    @Body(BodyOrDataPipe) payload: RejectDeviceSetupRequestDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (await this.stockWaitlist?.managed(requestId)) {
      throw new ConflictException('Manage offers, payment and assignment for this request in Stock Waitlist');
    }
    return rethrowAs(async () => {
      const result = await this.rejectSystemDeviceSetupRequestUseCase.execute(accessToken, requestId, payload.reason);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device_setup.rejected',
        entityType: 'device_setup_request',
        entityId: requestId,
        summary: 'Device setup request rejected',
        metadata: { reason: payload.reason },
      });
      return result;
    }, deviceSetupRules);
  }
}
