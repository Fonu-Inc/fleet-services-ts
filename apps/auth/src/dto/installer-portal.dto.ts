import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { NIGERIAN_STATES } from '@shared/nigeria';
import {
  INSTALLATION_TIME_SLOTS,
  MAX_INSTALLER_NOTES_LENGTH,
  MAX_REJECTION_REASON_LENGTH,
  MIN_REJECTION_REASON_LENGTH,
} from '../contexts/installation/domain/installation-order';
import {
  DISPLAY_LANGUAGES,
  DISPLAY_TIME_RANGES,
  SESSION_TIMEOUT_MINUTES,
} from '../contexts/installation/domain/installer-preferences';
import { ChangeSystemPasswordDto } from './change-system-password.dto';
import {
  INSTALLER_PRIORITY_LABELS,
  INSTALLER_SUPPORT_CATEGORIES,
  MAX_TICKET_DESCRIPTION_LENGTH,
} from '../contexts/installation/domain/installer-support';
import {
  ISSUE_OUTCOMES,
  MAX_RESOLUTION_NOTE_LENGTH,
} from '../contexts/installation/application/use-cases/admin-job-changes.use-cases';

export class UpdateInstallerProfileDto {
  @ApiPropertyOptional({ example: 'Tunde' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  firstName?: string;

  @ApiPropertyOptional({ example: 'Akinwale' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  lastName?: string;

  @ApiPropertyOptional({ example: '+2348032214478' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;

  @ApiPropertyOptional({ enum: NIGERIAN_STATES })
  @IsOptional()
  @IsString()
  state?: string;

  @ApiPropertyOptional({ example: 'Ikeja' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @ApiPropertyOptional({ example: 'Ikeja', nullable: true, description: 'Local government area; null or empty clears it' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  lga?: string | null;
}

export class UpdateInstallerNotificationPreferencesDto {
  @ApiPropertyOptional({ description: 'New installation offers (job_assigned)' })
  @IsOptional()
  @IsBoolean()
  newInstallationOffers?: boolean;

  @ApiPropertyOptional({ description: 'Schedule reminders (job_reminder)' })
  @IsOptional()
  @IsBoolean()
  scheduleReminders?: boolean;

  @ApiPropertyOptional({ description: 'Job and issue updates (job_updated, job_cancelled, issue_resolved, device_verified, device_verification_failed, job_withdrawn)' })
  @IsOptional()
  @IsBoolean()
  jobAndIssueUpdates?: boolean;

  @ApiPropertyOptional({ description: 'Support ticket updates (support_ticket_updated)' })
  @IsOptional()
  @IsBoolean()
  supportTicketUpdates?: boolean;

  @ApiPropertyOptional({ description: 'Send each notice by email too' })
  @IsOptional()
  @IsBoolean()
  emailAlerts?: boolean;

  @ApiPropertyOptional({ description: 'Send each notice to the installer app as a push' })
  @IsOptional()
  @IsBoolean()
  pushAlerts?: boolean;

  @ApiPropertyOptional({ description: 'Write each notice to the notification bell' })
  @IsOptional()
  @IsBoolean()
  inPlatformAlerts?: boolean;
}

export class UpdateInstallerDisplayPreferencesDto {
  @ApiPropertyOptional({ example: 'Africa/Lagos', description: 'IANA time zone name' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ enum: DISPLAY_TIME_RANGES })
  @IsOptional()
  @IsIn(DISPLAY_TIME_RANGES)
  defaultTimeRange?: string;

  @ApiPropertyOptional({ enum: DISPLAY_LANGUAGES })
  @IsOptional()
  @IsIn(DISPLAY_LANGUAGES)
  language?: string;

  @ApiPropertyOptional({ enum: SESSION_TIMEOUT_MINUTES, description: 'Idle minutes before the portal signs out' })
  @IsOptional()
  @IsIn(SESSION_TIMEOUT_MINUTES)
  sessionTimeoutMinutes?: number;
}

export class UpdateInstallerSecurityPreferencesDto {
  @ApiProperty({ enum: SESSION_TIMEOUT_MINUTES, description: 'Idle minutes before the portal signs out' })
  @IsIn(SESSION_TIMEOUT_MINUTES)
  sessionTimeoutMinutes!: number;
}

export class ChangeInstallerPasswordDto extends ChangeSystemPasswordDto {}

export class BindUnitDeviceDto {
  @ApiProperty({ description: 'The fleet device fitted as this unit' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  fleetDeviceId!: string;
}

export class RejectJobOfferDto {
  @ApiProperty({
    example: 'The site is outside my service route this week',
    minLength: MIN_REJECTION_REASON_LENGTH,
    maxLength: MAX_REJECTION_REASON_LENGTH,
    description: 'Trimmed before the length is checked.',
  })
  @IsString()
  reason!: string;
}

export class SetChecklistItemDto {
  @ApiProperty({ description: 'Tick or untick the item' })
  @IsBoolean()
  checked!: boolean;
}

export class SendDeviceCommandDto {
  @ApiProperty({ description: 'The unit index on the job' })
  @IsInt()
  unit!: number;

  @ApiProperty({ description: "One of the model's saved commands, exactly as saved, placeholders included", example: 'SERVER,0,{server_address},{server_port},0#' })
  @IsString()
  @MaxLength(500)
  command!: string;

  @ApiPropertyOptional({ description: 'Values for placeholders the system cannot fill, by placeholder name', example: { apn: 'web.gprs.mtnnigeria.net' } })
  @IsOptional()
  @IsObject()
  values?: Record<string, string>;

  @ApiPropertyOptional({ description: "The device SIM's number; saved on the unit for later sends", example: '+2348031234567' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  simNumber?: string;
}

export class SaveInstallerNotesDto {
  @ApiPropertyOptional({ nullable: true, maxLength: MAX_INSTALLER_NOTES_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_INSTALLER_NOTES_LENGTH)
  notes?: string | null;
}

export class CreateInstallerTicketDto {
  @ApiProperty({ enum: Object.keys(INSTALLER_SUPPORT_CATEGORIES) })
  @IsIn(Object.keys(INSTALLER_SUPPORT_CATEGORIES))
  category!: string;

  @ApiPropertyOptional({ description: "Required from the category's chips when it has any" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  issueCode?: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Your own title; the category and chip when left out' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @ApiPropertyOptional({ maxLength: 64, description: 'With category other: what it is about' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  otherCategory?: string;

  @ApiPropertyOptional({ description: 'One of your own jobs' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  relatedJobId?: string;

  @ApiProperty({ enum: Object.keys(INSTALLER_PRIORITY_LABELS) })
  @IsIn(Object.keys(INSTALLER_PRIORITY_LABELS))
  priority!: string;

  @ApiProperty({ maxLength: MAX_TICKET_DESCRIPTION_LENGTH })
  @IsString()
  @MaxLength(MAX_TICKET_DESCRIPTION_LENGTH)
  description!: string;

  @ApiProperty({ example: '+2348032214478' })
  @IsString()
  @MaxLength(20)
  callbackPhone!: string;
}

export class ResolveInstallationIssueDto {
  @ApiProperty({ enum: ISSUE_OUTCOMES, description: 'resume returns the job to the status the issue interrupted' })
  @IsIn(ISSUE_OUTCOMES)
  outcome!: 'resume' | 'cancel';

  @ApiPropertyOptional({ maxLength: MAX_RESOLUTION_NOTE_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RESOLUTION_NOTE_LENGTH)
  note?: string;
}

export class AssignInstallationOrderDto {
  @ApiProperty({ description: 'The active installer who will carry out the job.' })
  @IsString()
  @MaxLength(64)
  installerId!: string;
}

export class UpdateInstallationOrderDto {
  @ApiPropertyOptional({ example: '2026-10-02', description: 'At least one day and at most 90 days ahead' })
  @IsOptional()
  @IsString()
  scheduledDate?: string;

  @ApiPropertyOptional({ enum: INSTALLATION_TIME_SLOTS })
  @IsOptional()
  @IsIn(INSTALLATION_TIME_SLOTS)
  timeSlot?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @ApiPropertyOptional({ enum: NIGERIAN_STATES })
  @IsOptional()
  @IsString()
  state?: string;

  @ApiPropertyOptional({ description: 'Local government area, one of the state\'s. Left out of a move to another state, it is cleared' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  lga?: string;

  @ApiPropertyOptional({ example: 6.5244, description: 'The confirmed map pin, with longitude and inside Nigeria. Required when addressLine, city or state changes; may be sent alone' })
  @IsOptional()
  @IsNumber()
  latitude?: number;

  @ApiPropertyOptional({ example: 3.3792, description: 'Given with latitude' })
  @IsOptional()
  @IsNumber()
  longitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  siteContactName?: string;

  @ApiPropertyOptional({ example: '+2347014452219' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  siteContactPhone?: string;
}

export class JobRouteDto {
  @ApiProperty({ example: 6.4541, description: "The installer's current latitude" })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ example: 3.3947, description: "The installer's current longitude" })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;

  @ApiPropertyOptional({ example: 90, minimum: 0, maximum: 360, description: 'Direction of travel in degrees clockwise from north. Send it while moving, so a new route does not begin with a U-turn' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  heading?: number;
}
