import {
  Res,
  Body,
  Controller,
  Get,
  Param,
  BadRequestException,
  Post,
  Inject,
  Headers,
  StreamableFile,
  Patch,
  Query,
  UploadedFiles,
  UseInterceptors,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiProduces,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
  ApiQuery,
  ApiCreatedResponse,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import {
  AddStaffTicketAttachmentUseCase,
  RaiseStaffSupportTicketUseCase,
} from './contexts/support/application/use-cases/staff-support-tickets.use-cases';
import { InvalidTicketFieldError } from './contexts/support/application/use-cases/create-support-ticket.use-case';
import {
  MAX_TICKET_ATTACHMENT_BYTES,
  TicketAttachmentRejectedByScannerError,
  TicketAttachmentTooLargeError,
  TicketAttachmentTypeNotAllowedError,
} from './contexts/support/domain/support-ticket-attachment.errors';
import { StorageQuotaExceededError } from './storage-usage.repository';
import { ActivityLogService } from './activity-log.service';
import {
  AssignSystemSupportTicketUseCase,
  AssigneeNotSupportStaffError,
} from './contexts/support/application/use-cases/assign-system-support-ticket.use-case';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import {
  SystemSupportMessagesResponse,
  SystemSupportMessageActionResponse,
  SystemSupportTicketsListResponse,
  SystemSupportDashboardResponse,
  SystemSupportTicketActionResponse,
  SystemSupportTicketDetailResponse,
} from './dto/auth.schema';
import {
  TICKET_CATEGORIES,
  AssignTicketDto,
  UpdateTicketStatusDto,
  EscalateTicketDto,
  SendSupportMessageDto,
  RaiseStaffSupportTicketDto,
} from './dto/support.dto';
import { InvalidEscalationTargetError, EscalateSystemSupportTicketUseCase } from './contexts/support/application/use-cases/escalate-system-support-ticket.use-case';
import { ExportSystemSupportTicketsUseCase } from './contexts/support/application/use-cases/export-system-support-tickets.use-case';
import { GetSystemSupportDashboardUseCase } from './contexts/support/application/use-cases/get-system-support-dashboard.use-case';
import { GetSystemSupportTicketUseCase } from './contexts/support/application/use-cases/get-system-support-ticket.use-case';
import { ListSystemSupportTicketMessagesUseCase } from './contexts/support/application/use-cases/list-system-support-ticket-messages.use-case';
import { ListSystemSupportTicketsUseCase } from './contexts/support/application/use-cases/list-system-support-tickets.use-case';
import { SendSystemSupportMessageUseCase } from './contexts/support/application/use-cases/send-system-support-message.use-case';
import { InvalidTicketStatusError, UpdateSystemSupportTicketStatusUseCase } from './contexts/support/application/use-cases/update-system-support-ticket-status.use-case';
import { Portals, OnResource, Requires } from '@shared/access';
import { SUPPORT_TICKET_REPORTER_TYPES, type SupportTicketReporterType } from './contexts/support/domain/support-ticket.repository';
import { on, rethrowAs } from '@shared/errors';

function reporterTypeFilter(value?: string): SupportTicketReporterType | undefined {
  if (!value) return undefined;
  if (!(SUPPORT_TICKET_REPORTER_TYPES as readonly string[]).includes(value)) {
    throw new BadRequestException(`reporterType must be one of: ${SUPPORT_TICKET_REPORTER_TYPES.join(', ')}`);
  }
  return value as SupportTicketReporterType;
}

@ApiTags('System Support')
@Portals('admin')
@OnResource('admin.support')
@Controller('system/support')
export class SystemSupportTicketsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(GetSystemSupportDashboardUseCase) private readonly getSystemSupportDashboardUseCase: GetSystemSupportDashboardUseCase,
    @Inject(ListSystemSupportTicketsUseCase) private readonly listSystemSupportTicketsUseCase: ListSystemSupportTicketsUseCase,
    @Inject(GetSystemSupportTicketUseCase) private readonly getSystemSupportTicketUseCase: GetSystemSupportTicketUseCase,
    @Inject(UpdateSystemSupportTicketStatusUseCase) private readonly updateSystemSupportTicketStatusUseCase: UpdateSystemSupportTicketStatusUseCase,
    @Inject(AssignSystemSupportTicketUseCase) private readonly assignSystemSupportTicketUseCase: AssignSystemSupportTicketUseCase,
    @Inject(EscalateSystemSupportTicketUseCase) private readonly escalateSystemSupportTicketUseCase: EscalateSystemSupportTicketUseCase,
    @Inject(ListSystemSupportTicketMessagesUseCase) private readonly listSystemSupportTicketMessagesUseCase: ListSystemSupportTicketMessagesUseCase,
    @Inject(SendSystemSupportMessageUseCase) private readonly sendSystemSupportMessageUseCase: SendSystemSupportMessageUseCase,
    @Inject(ExportSystemSupportTicketsUseCase) private readonly exportSystemSupportTicketsUseCase: ExportSystemSupportTicketsUseCase,
    @Inject(RaiseStaffSupportTicketUseCase) private readonly raiseStaffTicketUseCase: RaiseStaffSupportTicketUseCase,
    @Inject(AddStaffTicketAttachmentUseCase) private readonly addStaffAttachmentUseCase: AddStaffTicketAttachmentUseCase,
  ) {
    super(activityLogService);
  }

  @Get('tickets/summary')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get support ticket counts summary' })
  @ApiOkResponse({ type: SystemSupportDashboardResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async getSystemSupportTicketsSummary(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.getSystemSupportDashboardUseCase.execute(accessToken));
  }

  @Get('tickets/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export support tickets as CSV' })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'category', required: false, enum: TICKET_CATEGORIES })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV export', schema: { type: 'string', format: 'binary' } })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async exportSystemSupportTickets(
    @Headers('authorization') authorization: string | undefined,
    @Query('status') status: string | undefined,
    @Query('category') category: string | undefined,
    @Query('search') search: string | undefined,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const exported = await this.exportSystemSupportTicketsUseCase.execute(accessToken, { status, category, search });
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return new StreamableFile(Buffer.from(exported.csv, 'utf8'));
    });
  }

  @Get('tickets')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all support tickets' })
  @ApiOkResponse({ type: SystemSupportTicketsListResponse })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'category', required: false, enum: TICKET_CATEGORIES })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'reporterType', required: false, enum: SUPPORT_TICKET_REPORTER_TYPES, description: 'installer is the installation desk' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async listSystemSupportTickets(
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('search') search?: string,
    @Query('reporterType') reporterType?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    const reporter = reporterTypeFilter(reporterType);
    return this.withAccessToken(() => this.listSystemSupportTicketsUseCase.execute(accessToken, { status, category, search, reporterType: reporter }));
  }

  // Anyone who can see a customer may raise a ticket about it; the use case keeps each caller to their customers.
  @Requires('admin.tenants.read')
  @Post('tickets')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Raise a ticket about a customer',
    description: 'Platform staff for any customer, order management for an enterprise customer, a customer support partner for an assigned customer only. The customer does not see it.',
  })
  @ApiCreatedResponse({ description: '{ status, data: { ticket } }' })
  @ApiBadRequestResponse({ description: 'Invalid ticket fields' })
  @ApiNotFoundResponse({ description: 'Customer outside the caller\'s scope' })
  async raiseStaffSupportTicket(
    @Body(BodyOrDataPipe) body: RaiseStaffSupportTicketDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const data = await this.raiseStaffTicketUseCase.execute(accessToken, body);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.support_ticket.raised',
        entityType: 'support_ticket',
        entityId: data.ticket.id,
        summary: `Ticket raised about tenant ${body.tenantId}`,
        metadata: { tenantId: body.tenantId },
      });
      return { status: true, message: 'Support ticket raised', data };
    }, [...accessTokenRules, on(InvalidTicketFieldError, (e) => new BadRequestException(e.message))]);
  }

  @Requires('admin.tenants.read')
  @Post('tickets/:ticketId/attachments')
  @UseInterceptors(FilesInterceptor('files', 5, { limits: { fileSize: MAX_TICKET_ATTACHMENT_BYTES, files: 5 } }))
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'string', format: 'binary' } } } },
  })
  @ApiOperation({ summary: 'Attach files to a ticket you raised from the admin portal', description: '10 MB per file.' })
  async attachToStaffSupportTicket(
    @Param('ticketId') ticketId: string,
    @UploadedFiles() files: Array<{ originalname: string; mimetype: string; buffer: Buffer }>,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (!files?.length) throw new BadRequestException('At least one file is required');
    return rethrowAs(async () => {
      const data = await this.addStaffAttachmentUseCase.execute(
        accessToken,
        ticketId,
        files.map((f) => ({ filename: f.originalname, contentType: f.mimetype, buffer: f.buffer })),
      );
      return { status: true, message: 'Attached', data };
    }, [
      ...accessTokenRules,
      on(TicketAttachmentTooLargeError, (e) => new BadRequestException(e.message)),
      on(TicketAttachmentTypeNotAllowedError, (e) => new BadRequestException(e.message)),
      on(TicketAttachmentRejectedByScannerError, (e) => new BadRequestException(e.message)),
      on(StorageQuotaExceededError, (e) => new HttpException(e.message, HttpStatus.PAYLOAD_TOO_LARGE)),
    ]);
  }

  @Get('tickets/:ticketId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get support ticket detail' })
  @ApiOkResponse({ type: SystemSupportTicketDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  @ApiNotFoundResponse({ description: 'Ticket not found' })
  async getSystemSupportTicket(
    @Param('ticketId') ticketId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.getSystemSupportTicketUseCase.execute(accessToken, ticketId));
  }

  @Patch('tickets/:ticketId/assign')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Assign a ticket to platform support staff, or clear the assignment' })
  @ApiOkResponse({ type: SystemSupportTicketActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system mutator' })
  @ApiNotFoundResponse({ description: 'Ticket not found' })
  @ApiBadRequestResponse({ description: 'Assignee is not platform support staff' })
  async assignSystemSupportTicket(
    @Param('ticketId') ticketId: string,
    @Body() body: AssignTicketDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.assignSystemSupportTicketUseCase.execute(
        accessToken,
        ticketId,
        body.assigneeId ?? null,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.support_ticket.assigned',
        entityType: 'support_ticket',
        entityId: ticketId,
        summary: body.assigneeId ? 'Ticket assigned' : 'Ticket assignment cleared',
        metadata: { assignedTo: body.assigneeId ?? null },
      });
      return result;
    }, [...accessTokenRules, on(AssigneeNotSupportStaffError, (e) => new BadRequestException(e.message))]);
  }

  @Patch('tickets/:ticketId/status')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update ticket status' })
  @ApiOkResponse({ type: SystemSupportTicketActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system mutator' })
  @ApiNotFoundResponse({ description: 'Ticket not found' })
  @ApiBadRequestResponse({ description: 'Invalid status' })
  async updateSystemSupportTicketStatus(
    @Param('ticketId') ticketId: string,
    @Body() body: UpdateTicketStatusDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.updateSystemSupportTicketStatusUseCase.execute(accessToken, ticketId, body.status);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.support_ticket.status_updated',
        entityType: 'support_ticket',
        entityId: ticketId,
        summary: `Ticket status updated to ${body.status}`,
      });
      return result;
    }, [...accessTokenRules, on(InvalidTicketStatusError, (e) => new BadRequestException(e.message))]);
  }

  @Patch('tickets/:ticketId/escalate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Escalate support ticket' })
  @ApiOkResponse({ type: SystemSupportTicketActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system mutator' })
  @ApiNotFoundResponse({ description: 'Ticket not found' })
  @ApiBadRequestResponse({ description: 'Invalid escalation target' })
  async escalateSystemSupportTicket(
    @Param('ticketId') ticketId: string,
    @Body() body: EscalateTicketDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.escalateSystemSupportTicketUseCase.execute(
        accessToken,
        ticketId,
        body.escalatedTo,
        body.referenceId,
        body.notes,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.support_ticket.escalated',
        entityType: 'support_ticket',
        entityId: ticketId,
        summary: `Ticket escalated to ${body.escalatedTo}`,
      });
      return result;
    }, [...accessTokenRules, on(InvalidEscalationTargetError, (e) => new BadRequestException(e.message))]);
  }

  @Get('tickets/:ticketId/messages')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List ticket messages (includes internal notes)' })
  @ApiOkResponse({ type: SystemSupportMessagesResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  @ApiNotFoundResponse({ description: 'Ticket not found' })
  async listSystemSupportTicketMessages(
    @Param('ticketId') ticketId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.listSystemSupportTicketMessagesUseCase.execute(accessToken, ticketId));
  }

  @Post('tickets/:ticketId/messages')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Send message or internal note on ticket' })
  @ApiCreatedResponse({ type: SystemSupportMessageActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system mutator' })
  @ApiNotFoundResponse({ description: 'Ticket not found' })
  async sendSystemSupportMessage(
    @Param('ticketId') ticketId: string,
    @Body() body: SendSupportMessageDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const result = await this.sendSystemSupportMessageUseCase.execute(
        accessToken,
        ticketId,
        body.message,
        body.isInternal ?? false,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: body.isInternal ? 'system.support_ticket.internal_note_added' : 'system.support_ticket.message_sent',
        entityType: 'support_ticket',
        entityId: ticketId,
        summary: body.isInternal ? 'Internal note added to ticket' : 'Message sent on ticket',
      });
      return result;
    });
  }
}
