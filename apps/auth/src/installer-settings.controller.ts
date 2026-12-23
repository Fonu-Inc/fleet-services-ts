import { Body, Controller, Get, Headers, Inject, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { OnResource, Portals, SignedIn } from '@shared/access';
import { ChangeInstallerPasswordUseCase } from './contexts/installation/application/use-cases/change-installer-password.use-case';
import { InstallerPreferencesUseCases } from './contexts/installation/application/use-cases/installer-preferences.use-cases';
import { ApiErrorResponse } from './dto/api-error.dto';
import {
  ChangeInstallerPasswordDto,
  SetInstallerAvailabilityDto,
  UpdateInstallerDisplayPreferencesDto,
  UpdateInstallerSecurityPreferencesDto,
} from './dto/installer-portal.dto';
import {
  AvailabilityHistoryResponse,
  InstallerAvailabilityResponse,
  InstallerDisplayPreferencesResponse,
  InstallerPasswordChangedResponse,
  InstallerWorkPreferencesResponse,
} from './dto/installer-settings-response.dto';
import { bearer, mapped, numeric, ok } from './installation-http';
import { InstallerErrors, InvalidInstallerBody } from './installer-openapi';

const NOTHING_TO_CHANGE = '"Nothing to change" for an empty body';

/** Settings: Account & Security password, Display Preferences and Work Preferences. */
@ApiTags('Installer portal')
@ApiBearerAuth()
@Portals('installer')
@OnResource('installer.profile')
@Controller('installer')
export class InstallerSettingsController {
  constructor(
    @Inject(ChangeInstallerPasswordUseCase) private readonly password: ChangeInstallerPasswordUseCase,
    @Inject(InstallerPreferencesUseCases) private readonly preferences: InstallerPreferencesUseCases,
  ) {}

  @Post('password')
  @SignedIn()
  @ApiOperation({
    summary: 'Change the password',
    description: 'As the system accounts change theirs: every session ends and a new token pair comes back.',
  })
  @ApiCreatedResponse({ description: 'The new session', type: InstallerPasswordChangedResponse })
  @InvalidInstallerBody('currentPassword and newPassword are each required, at least 8 characters (ValidationPipe array body).')
  @ApiErrorResponse(
    401,
    'Wrong current password: "Invalid credentials", as on the system accounts\' route. "Missing authorization" without a bearer token, "Invalid or expired access token" for a bad one.',
  )
  @InstallerErrors()
  async changePassword(@Body() body: ChangeInstallerPasswordDto, @Headers('authorization') authorization?: string) {
    const change = { currentPassword: body.currentPassword, newPassword: body.newPassword };
    return ok(await mapped(() => this.password.execute(bearer(authorization), change)), 'Password changed');
  }

  @Get('preferences/display')
  @ApiOperation({ summary: 'Time zone, time range, language and session timeout; Africa/Lagos, last_7_days, en and 60 until changed' })
  @ApiOkResponse({ description: 'The display preferences', type: InstallerDisplayPreferencesResponse })
  @InstallerErrors()
  async display(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.preferences.display(bearer(authorization))));
  }

  @Patch('preferences/display')
  @ApiOperation({ summary: 'Change any of timezone, defaultTimeRange, language and sessionTimeoutMinutes' })
  @ApiOkResponse({ description: 'The display preferences', type: InstallerDisplayPreferencesResponse })
  @InvalidInstallerBody(
    `"timezone must be an IANA time zone, such as Africa/Lagos", "defaultTimeRange must be one of: <ranges>", or ${NOTHING_TO_CHANGE}.`,
  )
  @InstallerErrors()
  async updateDisplay(@Body() body: UpdateInstallerDisplayPreferencesDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.preferences.updateDisplay(bearer(authorization), body)), 'Preferences updated');
  }

  @Get('preferences/security')
  @ApiOperation({ summary: 'Idle minutes before the portal signs out (sessionTimeoutMinutes, default 60)' })
  @InstallerErrors()
  async security(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.preferences.security(bearer(authorization))));
  }

  @Patch('preferences/security')
  @ApiOperation({ summary: 'Set sessionTimeoutMinutes: 15, 30, 60, 120, 240 or 480' })
  @InstallerErrors()
  async updateSecurity(@Body() body: UpdateInstallerSecurityPreferencesDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.preferences.updateSecurity(bearer(authorization), body)), 'Preferences updated');
  }

  @Get('preferences/work')
  @ApiOperation({ summary: 'Online status, and the working days, time slots and service areas set for the installer' })
  @ApiOkResponse({ description: 'The work preferences', type: InstallerWorkPreferencesResponse })
  @InstallerErrors()
  async work(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.preferences.work(bearer(authorization))));
  }

  @Put('availability')
  @ApiOperation({
    summary: 'Go online or offline',
    description: 'The only way this status changes; nothing switches it by itself. Automatic assignment skips an offline installer; jobs they hold and offers waiting stay. Each real change is logged; sending the current status changes and logs nothing.',
  })
  @ApiOkResponse({ description: 'The status now', type: InstallerAvailabilityResponse })
  @InvalidInstallerBody('"availability must be one of the following values: available, unavailable" (ValidationPipe array body).')
  @InstallerErrors()
  async setAvailability(@Body() body: SetInstallerAvailabilityDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.preferences.setAvailability(bearer(authorization), body.availability)), 'Availability updated');
  }

  @Get('availability/history')
  @ApiOperation({ summary: 'When I went online and offline, newest first' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 20, at most 100' })
  @ApiOkResponse({ description: 'The changes', type: AvailabilityHistoryResponse })
  @InstallerErrors()
  async availabilityHistory(
    @Query('page') page?: string, @Query('limit') limit?: string, @Headers('authorization') authorization?: string,
  ) {
    const query = { page: numeric(page), limit: numeric(limit) };
    return ok(await mapped(() => this.preferences.availabilityHistory(bearer(authorization), query)));
  }
}
