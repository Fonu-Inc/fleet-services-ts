import { Body, Controller, Get, Headers, Inject, Param, Post, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { MAX_TICKET_ATTACHMENT_BYTES } from './contexts/support/domain/support-ticket-attachment.errors';
import { MAX_TICKET_FILES } from './contexts/installation/application/use-cases/support/system-ticket-thread';
import type { UploadedDocumentFile } from './contexts/onboarding/domain/onboarding-document-file';
import { OnResource, Portals } from '@shared/access';
import { InstallerSupportUseCases } from './contexts/installation/application/use-cases/installer-support.use-cases';
import { CreateInstallerTicketDto } from './dto/installer-portal.dto';
import { bearer, mapped, numeric, ok } from './installation-http';
import { SUPPORT_TICKET_PRIORITIES, SUPPORT_TICKET_STATUSES } from './contexts/support/domain/support-ticket.repository';

/** The installer's own tickets and their conversation with the desk. Another installer's ticket answers as a missing one. */
@ApiTags('Installer portal')
@ApiBearerAuth()
@Portals('installer')
@OnResource('installer.support')
@Controller('installer/support/tickets')
export class InstallerSupportController {
  constructor(@Inject(InstallerSupportUseCases) private readonly support: InstallerSupportUseCases) {}

  @Post()
  @ApiOperation({ summary: 'Raise a ticket with the installation desk' })
  async create(@Body() body: CreateInstallerTicketDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.support.create(bearer(authorization), body)), 'Ticket raised');
  }

  @Get()
  @ApiOperation({ summary: 'My tickets with counts: total, open, inProgress, waitingOnTenant, escalated, resolved, closed (resolved and closed)' })
  @ApiQuery({ name: 'status', required: false, description: `Comma-separated: ${SUPPORT_TICKET_STATUSES.join(', ')}` })
  @ApiQuery({ name: 'category', required: false, description: 'Comma-separated' })
  @ApiQuery({ name: 'priority', required: false, description: `Comma-separated: ${SUPPORT_TICKET_PRIORITIES.join(', ')}` })
  @ApiQuery({ name: 'search', required: false, description: 'Ticket id (#tkt-1000), title or description' })
  @ApiQuery({ name: 'createdFrom', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'createdTo', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async list(
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('priority') priority?: string,
    @Query('search') search?: string,
    @Query('createdFrom') createdFrom?: string,
    @Query('createdTo') createdTo?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const query = {
      status, category, priority, search, createdFrom: createdFrom || undefined, createdTo: createdTo || undefined,
      page: numeric(page), limit: numeric(limit),
    };
    return ok(await mapped(() => this.support.list(bearer(authorization), query)));
  }

  @Get(':id')
  @ApiOperation({ summary: 'One of my tickets with its related job, attachments, conversation (messages) and history' })
  async detail(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.support.detail(bearer(authorization), id)));
  }

  @Post(':id/messages')
  @ApiOperation({ summary: 'Reply to the desk: { message }. A resolved or closed ticket takes none.' })
  async reply(@Param('id') id: string, @Body() body: { message?: unknown }, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.support.reply(bearer(authorization), id, body?.message)), 'Reply sent');
  }

  @Post(':id/attachments')
  @UseInterceptors(FilesInterceptor('files', MAX_TICKET_FILES, { limits: { fileSize: MAX_TICKET_ATTACHMENT_BYTES, files: MAX_TICKET_FILES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'string', format: 'binary' } } } } })
  @ApiOperation({ summary: 'Attach up to 5 files (10 MB each) to the ticket, or to one of my replies with messageId' })
  @ApiQuery({ name: 'messageId', required: false })
  async attach(
    @Param('id') id: string,
    @UploadedFiles() files?: UploadedDocumentFile[],
    @Query('messageId') messageId?: string,
    @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.support.attach(bearer(authorization), id, files ?? [], messageId || undefined)), 'Files attached');
  }

  @Get(':id/attachments/:attachmentId')
  @ApiOperation({ summary: 'A short-lived download link for one attachment' })
  async attachment(
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
    @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.support.attachmentLink(bearer(authorization), id, attachmentId)));
  }
}
