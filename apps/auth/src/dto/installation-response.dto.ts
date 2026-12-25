import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { StandardApiResponse } from '@shared/openapi';
import {
  INSTALLATION_ORDER_STATUSES,
  INSTALLATION_TIME_SLOTS,
  MAX_CANCEL_REASON_LENGTH,
  MAX_FEEDBACK_COMMENT_LENGTH,
} from '@auth/installation';
import { StageProgressSchema } from './onboarding-review-response.dto';

const NULLABLE_STRING = { type: String, nullable: true } as const;
const NULLABLE_DATE_TIME = { type: String, format: 'date-time', nullable: true } as const;
const BOOKING_DAY = { format: 'date', example: '2026-10-05' } as const;
const SLOT_LABEL = { example: 'Morning (8:00 – 12:00)' } as const;
export const SLOT_START = {
  format: 'date-time',
  example: '2026-10-05T07:00:00.000Z',
  description: 'Slot start: the booked Lagos day at the slot opening hour, as a UTC instant.',
} as const;
export const SLOT_END = {
  format: 'date-time',
  example: '2026-10-05T11:00:00.000Z',
  description: 'Slot end, as a UTC instant.',
} as const;

export class InstallerContactSchema {
  @ApiProperty() fullName!: string;
  @ApiProperty() team!: string;
  @ApiProperty() phoneNumber!: string;
  @ApiProperty() email!: string;
}

export class ScheduledInstallationSchema {
  @ApiProperty({ example: 'FL-0042' }) orderNumber!: string;
  @ApiProperty(BOOKING_DAY) scheduledDate!: string;
  @ApiProperty({ enum: [...INSTALLATION_TIME_SLOTS] }) timeSlot!: string;
  @ApiProperty(SLOT_LABEL) timeSlotLabel!: string;
  @ApiProperty({
    enum: [...INSTALLATION_ORDER_STATUSES],
    description: 'unassigned, or assigned when an installer was found at once.',
  })
  status!: string;
  @ApiProperty({ type: InstallerContactSchema, nullable: true })
  installer!: InstallerContactSchema | null;
  @ApiProperty({ description: 'Whether the account setup email was accepted for delivery.' })
  setupLinkSent!: boolean;
}

export class ScheduledInstallationResponse extends StandardApiResponse<ScheduledInstallationSchema> {
  @ApiProperty({ type: ScheduledInstallationSchema }) data!: ScheduledInstallationSchema;
}

export class InstallationOrderStatusSchema {
  @ApiProperty({ example: 'FL-0042' }) orderNumber!: string;
  @ApiProperty(BOOKING_DAY) scheduledDate!: string;
  @ApiProperty({ enum: [...INSTALLATION_TIME_SLOTS] }) timeSlot!: string;
  @ApiProperty(SLOT_LABEL) timeSlotLabel!: string;
  @ApiProperty(SLOT_START) scheduledAt!: string;
  @ApiProperty(SLOT_END) scheduledUntil!: string;
  @ApiProperty({ example: '12 Mazi Fedelis Street, Ikeja, Lagos' }) location!: string;
  @ApiProperty() siteContactName!: string;
  @ApiProperty() siteContactPhone!: string;
  @ApiProperty(NULLABLE_STRING) notes!: string | null;
  @ApiProperty({ enum: [...INSTALLATION_ORDER_STATUSES] }) status!: string;
  @ApiProperty(NULLABLE_DATE_TIME) completedAt!: string | null;
  @ApiProperty() deviceCount!: number;
}

export class AssignedInstallerSchema extends InstallerContactSchema {
  @ApiProperty(NULLABLE_STRING) photoUrl!: string | null;
}

export class DeviceAssignmentViewSchema {
  @ApiProperty({ example: 1 }) deviceIndex!: number;
  @ApiProperty() vehicleId!: string;
}

export class PickupPointSchema {
  @ApiProperty({ example: 'MTN Connect Store Ikeja' }) name!: string;
  @ApiProperty({ enum: ['Connect Store', 'Service Centre'] }) type!: string;
  @ApiProperty(NULLABLE_STRING) address!: string | null;
  @ApiProperty({ example: 'Ikeja' }) area!: string;
  @ApiProperty({ example: 'Lagos' }) state!: string;
  @ApiProperty({ enum: ['enterprise', 'owner_operator'] }) customerType!: string;
}

export class InstallationFeedbackSchema {
  @ApiProperty({ minimum: 1, maximum: 5 }) rating!: number;
  @ApiProperty(NULLABLE_STRING) comment!: string | null;
  @ApiProperty({ format: 'date-time' }) submittedAt!: string;
}

export class InstallationStatusSchema {
  @ApiProperty({
    type: InstallationOrderStatusSchema,
    nullable: true,
    description: 'Null, with every other field empty, when nothing is booked.',
  })
  order!: InstallationOrderStatusSchema | null;
  @ApiProperty({ type: AssignedInstallerSchema, nullable: true })
  installer!: AssignedInstallerSchema | null;
  @ApiProperty({ type: [DeviceAssignmentViewSchema] })
  assignments!: DeviceAssignmentViewSchema[];
  @ApiProperty({ type: [StageProgressSchema] }) progress!: StageProgressSchema[];
  @ApiProperty({ type: PickupPointSchema, nullable: true, description: 'Where the devices are collected; null when none was chosen.' })
  pickup!: PickupPointSchema | null;
  @ApiProperty({ type: InstallationFeedbackSchema, nullable: true })
  feedback!: InstallationFeedbackSchema | null;
}

export class InstallationStatusResponse extends StandardApiResponse<InstallationStatusSchema> {
  @ApiProperty({ type: InstallationStatusSchema }) data!: InstallationStatusSchema;
}

export class SilentDeviceSchema {
  @ApiProperty() deviceId!: string;
  @ApiProperty(NULLABLE_STRING) imei!: string | null;
  @ApiProperty({ example: 'Teltonika FMB920', description: 'Empty when the device was not found.' })
  model!: string;
  @ApiProperty(NULLABLE_STRING) vehicleId!: string | null;
  @ApiProperty(NULLABLE_DATE_TIME) lastSeen!: string | null;
  @ApiProperty({ example: 'No signal received yet' }) reason!: string;
}

export class InstallationConfirmationSchema {
  @ApiProperty({ example: 'FL-0042' }) orderNumber!: string;
  @ApiProperty({
    enum: ['connectivity_verification', 'fleet_ready'],
    description: 'fleet_ready once every device reports; otherwise still connectivity_verification.',
  })
  stage!: string;
  @ApiProperty() devicesChecked!: number;
  @ApiProperty() devicesReporting!: number;
  @ApiProperty({ type: [SilentDeviceSchema] }) failures!: SilentDeviceSchema[];
}

export class InstallationConfirmationResponse extends StandardApiResponse<InstallationConfirmationSchema> {
  @ApiProperty({ type: InstallationConfirmationSchema }) data!: InstallationConfirmationSchema;
}

export class CancelInstallationDto {
  @ApiPropertyOptional({ maxLength: MAX_CANCEL_REASON_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CANCEL_REASON_LENGTH)
  reason?: string;
}

export class SubmitInstallationFeedbackDto {
  @ApiProperty({ minimum: 1, maximum: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiPropertyOptional({ maxLength: MAX_FEEDBACK_COMMENT_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_FEEDBACK_COMMENT_LENGTH)
  comment?: string;
}

export class InstallationFeedbackResponse extends StandardApiResponse<InstallationFeedbackSchema> {
  @ApiProperty({ type: InstallationFeedbackSchema }) data!: InstallationFeedbackSchema;
}

export class InstallationCancellationSchema {
  @ApiProperty({ example: 'FL-0042' }) orderNumber!: string;
  @ApiProperty({ enum: ['cancelled'] }) status!: string;
  @ApiProperty(NULLABLE_DATE_TIME) cancelledAt!: string | null;
}

export class InstallationCancellationResponse extends StandardApiResponse<InstallationCancellationSchema> {
  @ApiProperty({ type: InstallationCancellationSchema }) data!: InstallationCancellationSchema;
}

export class JobVehicleSummarySchema {
  @ApiProperty() registrationNumber!: string;
  @ApiProperty() make!: string;
  @ApiProperty() model!: string;
}

export class JobDeviceSummarySchema {
  @ApiProperty() manufacturer!: string;
  @ApiProperty() model!: string;
}

export class JobLocationSchema {
  @ApiProperty() city!: string;
  @ApiProperty() state!: string;
}

export class JobInstallerSummarySchema {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() fullName!: string;
}

export class JobPartnerSchema {
  @ApiProperty() id!: string;
  @ApiProperty() companyName!: string;
}

export class WaitlistCountsSchema {
  @ApiProperty({ description: 'Unassigned jobs under the filters.' }) total!: number;
  @ApiProperty() requiresAttention!: number;
  @ApiProperty({ description: 'Booked date already past (Lagos).' }) overdue!: number;
  @ApiProperty({ description: 'Booked from today to seven days ahead (Lagos).' }) dueWithin7Days!: number;
}

export class JobIssueTicketSchema {
  @ApiProperty() id!: string;
  @ApiProperty({ example: '#tkt-12' }) displayId!: string;
}

export class JobPositionSchema {
  @ApiProperty({ example: 6.6018 }) latitude!: number;
  @ApiProperty({ example: 3.3515 }) longitude!: number;
}

export class JobListItemSchema {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'FL-0042' }) jobNumber!: string;
  @ApiProperty({ description: 'Organisation name, empty when the application is gone.' })
  customer!: string;
  @ApiProperty() siteContactName!: string;
  @ApiProperty() siteContactPhone!: string;
  @ApiProperty({ type: JobVehicleSummarySchema, nullable: true })
  firstVehicle!: JobVehicleSummarySchema | null;
  @ApiProperty({ type: JobDeviceSummarySchema, nullable: true })
  firstDevice!: JobDeviceSummarySchema | null;
  @ApiProperty({ type: JobLocationSchema }) location!: JobLocationSchema;
  @ApiProperty() vehicleCount!: number;
  @ApiProperty() deviceCount!: number;
  @ApiProperty(BOOKING_DAY) scheduledDate!: string;
  @ApiProperty(SLOT_START) scheduledAt!: string;
  @ApiProperty(SLOT_END) scheduledUntil!: string;
  @ApiProperty({ enum: [...INSTALLATION_ORDER_STATUSES] }) status!: string;
  @ApiProperty({ ...NULLABLE_DATE_TIME, description: 'When it was completed or cancelled.' })
  completedAt!: string | null;
}

export class InstallationJobListItemSchema extends JobListItemSchema {
  @ApiProperty({ type: JobPositionSchema, nullable: true, description: 'The confirmed map pin; null when the job has none.' })
  position!: JobPositionSchema | null;
  @ApiProperty({ description: 'Devices bought later are fitted at the pickup store, not at the customer.' }) atPickupStore!: boolean;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ ...NULLABLE_STRING, description: 'The onboarding application business email.' })
  customerEmail!: string | null;
  @ApiProperty({ ...NULLABLE_STRING, description: 'enterprise or owner_operator.' })
  tenantType!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ ...NULLABLE_DATE_TIME, description: 'When the installer started work.' })
  startedAt!: string | null;
  @ApiProperty({ type: JobInstallerSummarySchema, nullable: true })
  installer!: JobInstallerSummarySchema | null;
  @ApiProperty({
    type: JobIssueTicketSchema,
    nullable: true,
    description: 'The newest issue report, only while the job is issue_reported.',
  })
  issueTicket!: JobIssueTicketSchema | null;
  @ApiProperty({ ...NULLABLE_DATE_TIME, description: 'When it was cancelled; completedAt is only set for completed jobs.' })
  cancelledAt!: string | null;
  @ApiProperty({ type: JobPartnerSchema, nullable: true, description: 'The device partner the job is routed to.' })
  partner!: JobPartnerSchema | null;
  @ApiProperty({ description: 'Unassigned and nobody can take it now; always false for other statuses.' })
  requiresAttention!: boolean;
  @ApiProperty({ nullable: true, enum: ['no_ready_installer', 'no_installer_in_area', 'no_free_installer'] })
  attentionReason!: string | null;
}

export class OfferRejectionSchema {
  @ApiProperty() installerId!: string;
  @ApiProperty({ ...NULLABLE_STRING, description: 'Null when the installer record is gone.' })
  installerName!: string | null;
  @ApiProperty({ example: 'Vehicle location is outside my service route this week' }) reason!: string;
  @ApiProperty({ format: 'date-time' }) rejectedAt!: string;
}

/** The pin is customer.position here. */
export class InstallationJobDetailSchema extends OmitType(InstallationJobListItemSchema, ['position'] as const) {
  @ApiProperty({ type: [OfferRejectionSchema], description: 'Every installer who rejected the offer, oldest first.' })
  offerRejections!: OfferRejectionSchema[];
  @ApiProperty({ type: InstallationFeedbackSchema, nullable: true, description: "The customer's rating once the job is completed." })
  feedback!: InstallationFeedbackSchema | null;
}

export class InstallationJobDetailResponse extends StandardApiResponse<InstallationJobDetailSchema> {
  @ApiProperty({ type: InstallationJobDetailSchema }) data!: InstallationJobDetailSchema;
}

export class InstallationJobPageSchema {
  @ApiProperty({ type: [InstallationJobListItemSchema] })
  items!: InstallationJobListItemSchema[];
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 20, description: 'At most 100.' }) limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty({
    description: 'Jobs per status under the same filters, status aside. Every status is present.',
    example: { unassigned: 3, assigned: 1, scheduled: 4, en_route: 0, in_progress: 0, overdue: 0, issue_reported: 0, completed: 12, cancelled: 1 },
  })
  countsByStatus!: Record<string, number>;
  @ApiProperty({
    type: WaitlistCountsSchema,
    nullable: true,
    description: 'Set when the list is the waitlist: status=unassigned alone, or requiresAttention sent.',
  })
  waitlist!: WaitlistCountsSchema | null;
}

export class InstallationJobPageResponse extends StandardApiResponse<InstallationJobPageSchema> {
  @ApiProperty({ type: InstallationJobPageSchema }) data!: InstallationJobPageSchema;
}

export class InstallationJobChangeSchema {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'FL-0042' }) jobNumber!: string;
  @ApiProperty({ enum: [...INSTALLATION_ORDER_STATUSES] }) status!: string;
}

export class InstallationJobChangeResponse extends StandardApiResponse<InstallationJobChangeSchema> {
  @ApiProperty({ type: InstallationJobChangeSchema }) data!: InstallationJobChangeSchema;
}

export class InstallationJobAssignedInstallerSchema {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'INS-0042' }) code!: string;
  @ApiProperty() fullName!: string;
}

export class InstallationJobAssignmentSchema extends InstallationJobChangeSchema {
  @ApiProperty({ type: InstallationJobAssignedInstallerSchema })
  installer!: InstallationJobAssignedInstallerSchema;
}

export class InstallationJobAssignmentResponse extends StandardApiResponse<InstallationJobAssignmentSchema> {
  @ApiProperty({ type: InstallationJobAssignmentSchema }) data!: InstallationJobAssignmentSchema;
}

export class FleetDeviceSchema {
  @ApiProperty() id!: string;
  @ApiProperty(NULLABLE_STRING) name!: string | null;
  @ApiProperty() imei!: string;
  @ApiProperty() manufacturer!: string;
  @ApiProperty() model!: string;
  @ApiProperty() status!: string;
  @ApiProperty() statusLabel!: string;
  @ApiProperty(NULLABLE_STRING) deviceType!: string | null;
  @ApiProperty({
    ...NULLABLE_STRING,
    description: 'waiting, verified or failed; null before verification ever started.',
  })
  verificationStatus!: string | null;
}

export class BoundUnitSchema {
  @ApiProperty({ example: 1 }) index!: number;
  @ApiProperty() vehicleId!: string;
  @ApiProperty({ type: FleetDeviceSchema }) device!: FleetDeviceSchema;
}

export class BoundUnitResponse extends StandardApiResponse<BoundUnitSchema> {
  @ApiProperty({ type: BoundUnitSchema }) data!: BoundUnitSchema;
}
