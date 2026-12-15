import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrorResponse, ApiValidationErrorBody, OnboardingFieldErrorBody } from './dto/api-error.dto';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { Portals } from '@shared/access';
import {
  GetApplicationOrderUseCase,
  OnboardingApplicationRateLimitGuard,
  RemoveApplicationDeviceRequestUseCase,
  RequestApplicationDevicesUseCase,
} from '@auth/onboarding';
import { OnboardingFulfilmentDto } from './dto/onboarding-application.dto';
import {
  SetApplicationFulfilmentUseCase,
} from './contexts/onboarding/application/use-cases/application-fulfilment.use-cases';
import { ApplicationOrderResponse, OnboardingApplicationResponse } from './dto/onboarding-application-response.dto';
import { OnboardingDeviceRequestDto } from './dto/onboarding-vehicle.dto';
import { OnboardingActivityInterceptor, RecordsApplicationActivity } from './onboarding-activity.interceptor';
import {
  APPLICATION_TOKEN_HEADER,
  NOT_FOUND,
  NOT_EDITABLE,
  FIELD_OR_WHITELIST,
  TokenErrors,
  ApplicationTokenHeader,
  runOnboarding,
  requireApplicationToken,
} from './onboarding-applications.shared';

@ApiTags('Onboarding Applications')
@Portals('public')
@Controller('onboarding/applications')
@UseGuards(OnboardingApplicationRateLimitGuard)
@UseInterceptors(OnboardingActivityInterceptor)
export class OnboardingApplicationDevicesController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(RequestApplicationDevicesUseCase)
    private readonly requestDevices: RequestApplicationDevicesUseCase,
    @Inject(RemoveApplicationDeviceRequestUseCase)
    private readonly removeDeviceRequest: RemoveApplicationDeviceRequestUseCase,
    @Inject(GetApplicationOrderUseCase)
    private readonly applicationOrder: GetApplicationOrderUseCase,
    @Inject(SetApplicationFulfilmentUseCase)
    private readonly setFulfilment: SetApplicationFulfilmentUseCase,
  ) {
    super(activityLogService);
  }

  @Post(':applicationId/device-requests')
  @ApiOperation({
    summary: 'Request tracking devices',
    description:
      'Devices are fitted one per vehicle, so the total requested cannot exceed the vehicles on the application, and submit needs one per vehicle unless a stock shortfall was accepted. The body is validated first. Both outcomes are a 201 with status true, so read data.requestSaved.',
  })
  @ApiCreatedResponse({
    description:
      'Saved: data is the application plus requestSaved: true, requiresConfirmation: false, requestedQuantity (all devices requested on the application, this request included), availableQuantity and simAllocationQuantity. Nothing saved because stock is short: data is only { requestSaved: false, requiresConfirmation: true, requestedQuantity, availableQuantity, simAllocationQuantity, message }. Send the same request again with confirmAvailableQuantity: true to place it anyway.',
    type: OnboardingApplicationResponse,
  })
  @ApiErrorResponse(
    400,
    `${FIELD_OR_WHITELIST} Asking for more devices than vehicles is field "quantity".`,
    OnboardingFieldErrorBody,
    ApiValidationErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('devices_requested', 'Devices requested')
  async requestApplicationDevices(
    @Param('applicationId') applicationId: string,
    @Body() payload: OnboardingDeviceRequestDto,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.requestDevices.execute({
        applicationId,
        applicationToken: token,
        quantity: payload.quantity,
        deviceModelId: payload.deviceModelId,
        useCase: payload.useCase,
        notes: payload.notes,
        confirmAvailableQuantity: payload.confirmAvailableQuantity,
      }),
    );
  }

  @Put(':applicationId/fulfilment')
  @ApiOperation({
    summary: 'Set how the devices reach the applicant',
    description:
      'Pickup needs pickupLocationId from the pickup-locations list; delivery (Enterprise only) needs deliveryStreet, deliveryCity and deliveryState.',
  })
  @ApiOkResponse({ description: 'Fulfilment saved', type: OnboardingApplicationResponse })
  @ApiErrorResponse(400, FIELD_OR_WHITELIST, OnboardingFieldErrorBody, ApiValidationErrorBody)
  @TokenErrors()
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('fulfilment_set', 'Device fulfilment chosen')
  async setApplicationFulfilment(
    @Param('applicationId') applicationId: string,
    @Body() payload: OnboardingFulfilmentDto,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.setFulfilment.execute({ applicationId, applicationToken: token, ...payload }),
    );
  }

  @Patch(':applicationId/device-requests/:requestId')
  @ApiOperation({
    summary: 'Change a device request',
    description:
      'Same rules and responses as adding one, with this request\'s own devices freed for its new quantity. Saved in place; on a stock shortfall nothing changes until it is repeated with confirmAvailableQuantity: true.',
  })
  @ApiOkResponse({ description: 'Same shape as adding a device request', type: OnboardingApplicationResponse })
  @ApiErrorResponse(
    400,
    `${FIELD_OR_WHITELIST} Asking for more devices than vehicles is field "quantity".`,
    OnboardingFieldErrorBody,
    ApiValidationErrorBody,
  )
  @TokenErrors(`${NOT_FOUND}, or "Device request not found"`)
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('device_request_updated', 'Device request updated')
  async updateApplicationDeviceRequest(
    @Param('applicationId') applicationId: string,
    @Param('requestId') requestId: string,
    @Body() payload: OnboardingDeviceRequestDto,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.requestDevices.execute({
        applicationId,
        applicationToken: token,
        requestId,
        quantity: payload.quantity,
        deviceModelId: payload.deviceModelId,
        useCase: payload.useCase,
        notes: payload.notes,
        confirmAvailableQuantity: payload.confirmAvailableQuantity,
      }),
    );
  }

  @Delete(':applicationId/device-requests/:requestId')
  @ApiOperation({ summary: 'Withdraw a device request' })
  @ApiOkResponse({
    description: 'Device request removed',
    type: OnboardingApplicationResponse,
  })
  @TokenErrors(`${NOT_FOUND}, or "Device request not found"`)
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('device_request_withdrawn', 'Device request withdrawn')
  async removeApplicationDeviceRequest(
    @Param('applicationId') applicationId: string,
    @Param('requestId') requestId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.removeDeviceRequest.execute({
        applicationId,
        applicationToken: token,
        requestId,
      }),
    );
  }

  @Get(':applicationId/order')
  @ApiOperation({
    summary: 'Get the order for an application',
    description:
      'What the applicant owes: the plan once, the installation fee per device, and the total. Priced from the application, never from the request.',
  })
  @ApiOkResponse({ description: 'Order returned', type: ApplicationOrderResponse })
  @TokenErrors()
  @ApiErrorResponse(
    409,
    'Cannot be priced: "No M2M licence plan was chosen", "The chosen M2M licence plan is no longer available", or "No devices were requested"',
  )
  @ApplicationTokenHeader()
  async order(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() => this.applicationOrder.execute(applicationId, token));
  }
}
