import {
  Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { MAX_TICKET_ATTACHMENT_BYTES } from './contexts/support/domain/support-ticket-attachment.errors';
import { MAX_TICKET_FILES } from './contexts/installation/application/use-cases/support/system-ticket-thread';
import type { UploadedDocumentFile } from './contexts/onboarding/domain/onboarding-document-file';
import { PartnerAccountUseCases } from './contexts/device-partner/application/partner-account.use-cases';
import { PartnerSupportUseCases, PARTNER_SUPPORT_CATEGORIES } from './contexts/device-partner/application/partner-support.use-cases';
import { ChangeInstallerPasswordDto } from './dto/installer-portal.dto';
import { bearer, numeric, ok } from './installation-http';
import { mapped } from './device-partner-http';

const FILES_BODY = { schema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'string', format: 'binary' } } } } };
const filesUpload = () => FilesInterceptor('files', MAX_TICKET_FILES, { limits: { fileSize: MAX_TICKET_ATTACHMENT_BYTES, files: MAX_TICKET_FILES } });

/** The device partner's password, session timeout, notification preferences and notification bell. */
@ApiTags('Device partner portal')
@ApiBearerAuth()
@Portals('installer')
@Controller('installer/partner')
export class PartnerAccountController {
  constructor(@Inject(PartnerAccountUseCases) private readonly account: PartnerAccountUseCases) {}

  @Post('password')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Change the password: every other session ends and a new token pair comes back. A wrong current password is 401 "Invalid credentials".' })
  async changePassword(@Body() body: ChangeInstallerPasswordDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.changePassword(bearer(authorization), body)), 'Password changed');
  }

  @Get('preferences/security')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Portal session timeout in minutes (default 60)' })
  async security(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.security(bearer(authorization))));
  }

  @Patch('preferences/security')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Set sessionTimeoutMinutes: 15, 30, 60, 120, 240 or 480' })
  async updateSecurity(@Body() body: { sessionTimeoutMinutes?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.updateSecurity(bearer(authorization), body ?? {})), 'Preferences updated');
  }

  @Get('preferences/notifications')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Which notifications the partner gets; every one is on until turned off' })
  async notificationPreferences(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.notificationPreferences(bearer(authorization))));
  }

  @Patch('preferences/notifications')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Change any of the notification toggles (booleans)' })
  async updateNotificationPreferences(@Body() body: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.updateNotificationPreferences(bearer(authorization), body ?? {})), 'Preferences updated');
  }

  @Get('preferences/display')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Default time zone and language; Africa/Lagos and en until changed' })
  async displayPreferences(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.displayPreferences(bearer(authorization))));
  }

  @Patch('preferences/display')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Change timezone (IANA name) and/or language (en, ha, yo, ig, pcm)' })
  async updateDisplayPreferences(@Body() body: { timezone?: unknown; language?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.updateDisplayPreferences(bearer(authorization), body ?? {})), 'Preferences updated');
  }

  @Get('notifications')
  @OnResource('installer.jobs')
  @ApiOperation({ summary: 'The bell: the last 90 days of model decisions, stock, installation, installer and support events the partner chose, newest first' })
  @ApiQuery({ name: 'unread', required: false, type: Boolean })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async notifications(
    @Query('unread') unread?: string, @Query('page') page?: string, @Query('limit') limit?: string, @Headers('authorization') authorization?: string,
  ) {
    const query = { unread: unread === 'true', page: numeric(page), limit: numeric(limit) };
    return ok(await mapped(() => this.account.notifications(bearer(authorization), query)));
  }

  @Post('notifications/read-all')
  @OnResource('installer.jobs')
  @ApiOperation({ summary: 'Mark every notification read' })
  async readAll(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.markAllRead(bearer(authorization))));
  }

  @Post('notifications/:id/read')
  @OnResource('installer.jobs')
  @ApiOperation({ summary: 'Mark one notification read' })
  async read(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.account.markRead(bearer(authorization), id)));
  }
}

/** The partner's own tickets with the platform support desk. Another partner's ticket answers as a missing one. */
@ApiTags('Device partner portal')
@ApiBearerAuth()
@Portals('installer')
@OnResource('installer.support')
@Controller('installer/partner/support/tickets')
export class PartnerSupportController {
  constructor(@Inject(PartnerSupportUseCases) private readonly support: PartnerSupportUseCases) {}

  @Post()
  @ApiOperation({
    summary: 'Raise a ticket: title, description, category, priority, optional issueType and installationId. Add files with POST :id/attachments.',
    description: `category: ${Object.keys(PARTNER_SUPPORT_CATEGORIES).join(', ')}`,
  })
  async create(@Body() body: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.support.create(bearer(authorization), body ?? {})), 'Ticket raised');
  }

  @Get()
  @ApiOperation({ summary: 'My tickets with counts by status' })
  @ApiQuery({ name: 'status', required: false, description: 'Comma-separated' })
  @ApiQuery({ name: 'category', required: false, description: 'Comma-separated' })
  @ApiQuery({ name: 'priority', required: false, description: 'Comma-separated' })
  @ApiQuery({ name: 'search', required: false, description: 'Ticket id (#tkt-1000), title or description' })
  @ApiQuery({ name: 'createdFrom', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'createdTo', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async list(@Query() q: Record<string, string | undefined>, @Headers('authorization') authorization?: string) {
    const query = {
      status: q.status, category: q.category, priority: q.priority, search: q.search, createdFrom: q.createdFrom, createdTo: q.createdTo,
      page: numeric(q.page), limit: numeric(q.limit),
    };
    return ok(await mapped(() => this.support.list(bearer(authorization), query)));
  }

  @Get(':id')
  @ApiOperation({ summary: 'One ticket with its conversation, attachments and history' })
  async detail(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.support.detail(bearer(authorization), id)));
  }

  @Post(':id/messages')
  @ApiOperation({ summary: 'Reply to the support desk: { message }. A resolved or closed ticket takes none.' })
  async reply(@Param('id') id: string, @Body() body: { message?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.support.reply(bearer(authorization), id, body?.message)), 'Reply sent');
  }

  @Post(':id/attachments')
  @UseInterceptors(filesUpload())
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILES_BODY)
  @ApiOperation({ summary: 'Attach up to 5 files (10 MB each) to the ticket, or to one of my replies with messageId' })
  @ApiQuery({ name: 'messageId', required: false })
  async attach(
    @Param('id') id: string, @UploadedFiles() files?: UploadedDocumentFile[], @Query('messageId') messageId?: string,
    @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.support.attach(bearer(authorization), id, files ?? [], messageId || undefined)), 'Files attached');
  }

  @Get(':id/attachments/:attachmentId')
  @ApiOperation({ summary: 'A short-lived download link for one attachment' })
  async attachment(@Param('id') id: string, @Param('attachmentId') attachmentId: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.support.attachmentLink(bearer(authorization), id, attachmentId)));
  }
}
