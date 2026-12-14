import {
  BadRequestException,
  Body,
  ConflictException,
  ServiceUnavailableException,
  Param,
  Inject,
  Get,
  Req,
  Patch,
  Controller,
  UseGuards,
  Post,
} from "@nestjs/common";
import { ApiCreatedResponse, ApiOperation, ApiBadRequestResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Roles, Role, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { CONSENT_CHANNELS, type ConsentChannel } from "./contexts/fleet/drivers/domain/driver-consent.repository";
import {
  DriverConsentRequiredError,
  DriverMessagingUseCase,
} from "./contexts/fleet/drivers/application/use-cases/driver-messaging.use-case";
import { DriverMessageDispatchError } from "./contexts/fleet/drivers/infrastructure/http-driver-messenger";
import { Portals, OnResource, Requires } from "@shared/access";
import { FleetRequestContext } from "./base.controller";
import { ListDriversUseCase } from "./contexts/fleet/drivers";
import { RecordDriverConsentDto, SendDriverMessageDto } from "./dto/driver.dto";
import { TenantScoped } from "./tenant-scoped.decorator";
import { on, rethrowAs } from "@shared/errors";
import { DriversControllerBase } from "./drivers-base.controller";

const messageRules = [
  on(DriverConsentRequiredError, (error) =>
    new ConflictException({ message: error.message, channel: error.channel, consentState: error.state }),
  ),
  on(DriverMessageDispatchError, (error) => new ServiceUnavailableException(error.message)),
];

@ApiTags("Drivers")
@Portals("tenant")
@OnResource("tenant.drivers")
@Controller("drivers")
@TenantScoped()
@UseGuards(RolesGuard)
export class DriverMessagingController extends DriversControllerBase {
  constructor(
    @Inject(AuditLogService) auditLog: AuditLogService,
    @Inject(EVENT_BUS) bus: EventBus,
    @Inject(ListDriversUseCase) listDriversUseCase: ListDriversUseCase,
    @Inject(VEHICLE_REPOSITORY) vehicleRepository: VehicleRepository,
    @Inject(DriverMessagingUseCase) private readonly driverMessagingUseCase: DriverMessagingUseCase,
  ) {
    super(auditLog, bus, listDriversUseCase, vehicleRepository);
  }

  @Get(":id/consent")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({
    summary: "Messaging consent for a driver",
    description:
      "WhatsApp and SMS consent state. WhatsApp needs an explicit opt-in before anything can be sent; SMS is permitted until the driver opts out.",
  })
  @ApiOkResponse({ description: "Consent state per channel" })
  async getDriverConsent(@Param("id") id: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const data = await this.driverMessagingUseCase.listConsent(tenantId, id);
    return { status: true, message: "success", data };
  }

  @Requires("tenant.drivers.read", "tenant.messaging.manage")
  @Post(":id/consent/:channel/request")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({
    summary: "Ask a driver to opt in",
    description:
      "Sends the opt-in request and marks consent pending. Pending is not consent — the driver's reply is what grants it, so sending stays blocked until they answer.",
  })
  @ApiOkResponse({ description: "Opt-in requested" })
  @ApiBadRequestResponse({ description: "Unknown channel, or the driver has no number on that channel" })
  async requestDriverConsent(
    @Param("id") id: string,
    @Param("channel") channel: string,
    @Req() req: FleetRequestContext,
  ) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const data = await this.driverMessagingUseCase.requestConsent(
      tenantId,
      id,
      this.parseConsentChannel(channel),
    );
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: id,
      action: "driver.consent_requested",
      summary: `Opt-in requested on ${channel}`,
      metadata: { channel },
    });
    return { status: true, message: "Opt-in request sent", data };
  }

  @Patch(":id/consent/:channel")
  @Roles(Role.ENTERPRISE_ADMIN)
  @ApiOperation({
    summary: "Record a consent answer",
    description:
      "Records what the driver said, whether they replied on the channel or told an operator directly. Also used to honour an opt-out.",
  })
  @ApiOkResponse({ description: "Consent recorded" })
  async recordDriverConsent(
    @Param("id") id: string,
    @Param("channel") channel: string,
    @Body() payload: RecordDriverConsentDto,
    @Req() req: FleetRequestContext,
  ) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const data = await this.driverMessagingUseCase.recordResponse(
      tenantId,
      id,
      this.parseConsentChannel(channel),
      payload.state,
      payload.source ?? "operator",
    );
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: id,
      action: `driver.consent_${payload.state}`,
      summary: `Driver ${payload.state === "opted_in" ? "opted in to" : "opted out of"} ${channel}`,
      metadata: { channel, source: payload.source ?? "operator" },
    });
    return { status: true, message: "Consent recorded", data };
  }

  @Requires("tenant.drivers.read", "tenant.messaging.manage")
  @Post(":id/messages/:channel")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({
    summary: "Message a driver",
    description:
      "Sends on WhatsApp or SMS through the configured provider. Refused with 409 when consent does not allow it, so the caller can prompt for an opt-in rather than silently failing.",
  })
  @ApiCreatedResponse({ description: "Message sent" })
  @ApiBadRequestResponse({ description: "Empty message, or no number on that channel" })
  async messageDriver(
    @Param("id") id: string,
    @Param("channel") channel: string,
    @Body() payload: SendDriverMessageDto,
    @Req() req: FleetRequestContext,
  ) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const parsedChannel = this.parseConsentChannel(channel);

    return rethrowAs(async () => {
      const data = await this.driverMessagingUseCase.sendMessage(tenantId, id, parsedChannel, payload.message);
      await this.recordActivity(req, {
        entityType: "driver",
        entityId: id,
        action: "driver.messaged",
        summary: `Message sent on ${parsedChannel}`,
        metadata: { channel: parsedChannel, reference: data.reference },
      });
      return { status: true, message: "Message sent", data };
    }, messageRules);
  }

  private parseConsentChannel(raw: string): ConsentChannel {
    const channel = raw?.trim().toLowerCase();
    if (!(CONSENT_CHANNELS as readonly string[]).includes(channel)) {
      throw new BadRequestException(`Channel must be one of: ${CONSENT_CHANNELS.join(", ")}`);
    }
    return channel as ConsentChannel;
  }

}
