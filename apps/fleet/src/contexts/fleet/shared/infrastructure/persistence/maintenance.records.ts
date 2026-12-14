import { EntitySchema } from "@mikro-orm/core";

export class MaintenanceProfileRecord {
  id!: string;
  tenantId!: string;
  vehicleId!: string;
  serviceType!: string;
  serviceLabel!: string;
  intervalType!: string;
  intervalDays!: number | null;
  intervalMonths!: number | null;
  intervalKm!: number | null;
  lastServiceDate!: string | null;
  lastServiceMileage!: number | null;
  currentMileage!: number | null;
  mileageSource!: string;
  nextDueDate!: string | null;
  nextDueMileage!: number | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const MaintenanceProfileRecordSchema = new EntitySchema<MaintenanceProfileRecord>({
  class: MaintenanceProfileRecord,
  tableName: "fleet_maintenance_profiles",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleId: { type: "string", length: 255 },
    serviceType: { type: "string", length: 64 },
    serviceLabel: { type: "string", length: 255 },
    intervalType: { type: "string", length: 16 },
    intervalDays: { type: "integer", nullable: true },
    intervalMonths: { type: "integer", nullable: true },
    intervalKm: { type: "integer", nullable: true },
    lastServiceDate: { type: "string", length: 10, nullable: true },
    lastServiceMileage: { type: "integer", nullable: true },
    currentMileage: { type: "integer", nullable: true },
    mileageSource: { type: "string", length: 16 },
    nextDueDate: { type: "string", length: 10, nullable: true },
    nextDueMileage: { type: "integer", nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
});

export class MaintenanceReminderScheduleRecord {
  id!: string;
  tenantId!: string;
  recipientEmail!: string;
  leadDays!: number;
  enabled!: boolean;
  lastRunAt!: Date | null;
  lastSentCount!: number | null;
  createdBy!: string;
  createdAt!: Date;
  updatedAt!: Date;
}

export const MaintenanceReminderScheduleRecordSchema =
  new EntitySchema<MaintenanceReminderScheduleRecord>({
    class: MaintenanceReminderScheduleRecord,
    tableName: "fleet_maintenance_reminder_schedules",
    properties: {
      id: { type: "string", primary: true },
      tenantId: { fieldName: "tenant_id", type: "string", length: 64, unique: true },
      recipientEmail: { fieldName: "recipient_email", type: "string", length: 254 },
      leadDays: { fieldName: "lead_days", type: "number", default: 30 },
      enabled: { type: "boolean", default: true },
      lastRunAt: { fieldName: "last_run_at", type: "datetime", nullable: true },
      lastSentCount: { fieldName: "last_sent_count", type: "number", nullable: true },
      createdBy: { fieldName: "created_by", type: "string", length: 64 },
      createdAt: { fieldName: "created_at", type: "datetime", defaultRaw: "now()" },
      updatedAt: {
        fieldName: "updated_at",
        type: "datetime",
        onUpdate: () => new Date(),
        defaultRaw: "now()",
      },
    },
  });

export class MaintenanceRecordOrmRecord {
  id!: string;
  tenantId!: string;
  vehicleId!: string;
  maintenanceType!: string;
  serviceCategory!: string | null;
  description!: string | null;
  status!: string;
  priority!: string;
  scheduledDate!: string | null;
  completedDate!: string | null;
  cost!: number | null;
  currency!: string;
  technician!: string | null;
  workshop!: string | null;
  notes!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const MaintenanceRecordOrmSchema = new EntitySchema<MaintenanceRecordOrmRecord>({
  class: MaintenanceRecordOrmRecord,
  tableName: "fleet_maintenance_records",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleId: { type: "string", length: 255 },
    maintenanceType: { type: "string", length: 64 },
    serviceCategory: { fieldName: "service_category", type: "string", length: 100, nullable: true },
    description: { type: "text", nullable: true },
    status: { type: "string", length: 32, defaultRaw: "'scheduled'" },
    priority: { type: "string", length: 16, defaultRaw: "'medium'" },
    scheduledDate: { type: "string", length: 10, nullable: true },
    completedDate: { type: "string", length: 10, nullable: true },
    cost: { type: "decimal", runtimeType: "number", nullable: true, precision: 12, scale: 2 },
    currency: { type: "string", length: 8, defaultRaw: "'NGN'" },
    technician: { type: "string", length: 255, nullable: true },
    workshop: { type: "string", length: 150, nullable: true },
    notes: { type: "text", nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
});
