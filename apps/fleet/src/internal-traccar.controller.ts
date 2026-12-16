import { BadRequestException, Body, Controller, Get, Inject, Post, Query, UseGuards } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { RolesGuard, SkipTenantScope } from "@shared/rbac";
import { Portals, OnResource } from "@shared/access";
import { PlatformActorGuard } from "./platform-actor.guard";
import { TraccarCommandGateway } from "./contexts/fleet/devices/infrastructure/traccar/traccar-command.gateway";

const IMEI = /^\d{8,20}$/;
const COMMAND = /^[\x20-\x7e]{1,160}$/;

function imeiOf(value: unknown): string {
  const imei = typeof value === "string" ? value.trim() : "";
  if (!IMEI.test(imei)) throw new BadRequestException("imei must be 8 to 20 digits");
  return imei;
}

/** Auth's setup checks: a tracker's live state on Traccar, and commands sent to it over GPRS. */
@ApiExcludeController()
@Portals("service")
@OnResource("tenant.vehicles")
@SkipTenantScope()
@Controller("internal/traccar")
@UseGuards(RolesGuard, PlatformActorGuard)
export class InternalTraccarController {
  constructor(@Inject(TraccarCommandGateway) private readonly traccar: TraccarCommandGateway) {}

  @Get("state")
  async state(@Query("imei") imei: string, @Query("since") since?: string) {
    const from = since ? new Date(since) : null;
    if (from && Number.isNaN(from.getTime())) throw new BadRequestException("since must be an ISO date");
    return { status: true, message: "success", data: await this.traccar.state(imeiOf(imei), from) };
  }

  /** The tracker's recent reports, for auth's telemetry-only device check and the installer's live panel. */
  @Get("telemetry")
  async telemetry(@Query("imei") imei: string, @Query("since") since?: string, @Query("limit") limit?: string) {
    const from = since ? new Date(since) : new Date(Date.now() - 3 * 60 * 60 * 1000);
    if (Number.isNaN(from.getTime())) throw new BadRequestException("since must be an ISO date");
    const count = Math.min(50, Math.max(1, Number(limit) || 10));
    return { status: true, message: "success", data: await this.traccar.telemetry(imeiOf(imei), from, count) };
  }

  @Post("commands")
  async send(@Body() body: { imei?: unknown; command?: unknown }) {
    const command = typeof body?.command === "string" ? body.command.trim() : "";
    if (!COMMAND.test(command)) throw new BadRequestException("command must be 1 to 160 printable characters");
    return { status: true, message: "success", data: await this.traccar.send(imeiOf(body?.imei), command) };
  }
}
