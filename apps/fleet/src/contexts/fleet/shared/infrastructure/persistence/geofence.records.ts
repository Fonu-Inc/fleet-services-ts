import { EntitySchema } from "@mikro-orm/core";

export class GeofenceZoneRecord {
  id!: string;
  tenantId!: string;
  name!: string;
  description!: string | null;
  zoneType!: string;
  coordinates!: [number, number][];
  centerLatitude!: number | null;
  centerLongitude!: number | null;
  radiusMeters!: number | null;
  status!: string;
  category!: string;
  entryAlertsEnabled!: boolean;
  exitAlertsEnabled!: boolean;
  dwellAlertsEnabled!: boolean;
  dwellMinutes!: number | null;
  speedLimitEnabled!: boolean;
  speedLimitKph!: number | null;
  scheduleEnabled!: boolean;
  scheduleTimezone!: string | null;
  scheduleDays!: string[];
  scheduleStartTime!: string | null;
  scheduleEndTime!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const GeofenceZoneRecordSchema = new EntitySchema<GeofenceZoneRecord>({
  class: GeofenceZoneRecord,
  tableName: "fleet_geofence_zones",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    name: { type: "string", length: 255 },
    description: { type: "text", nullable: true },
    zoneType: { type: "string", length: 64, defaultRaw: "'general'" },
    coordinates: { type: "json" },
    centerLatitude: { type: "float", nullable: true },
    centerLongitude: { type: "float", nullable: true },
    radiusMeters: { type: "float", nullable: true },
    status: { type: "string", length: 16, defaultRaw: "'ACTIVE'" },
    category: { type: "string", length: 64, defaultRaw: "'general'" },
    entryAlertsEnabled: { type: "boolean", defaultRaw: "true" },
    exitAlertsEnabled: { type: "boolean", defaultRaw: "true" },
    dwellAlertsEnabled: { type: "boolean", defaultRaw: "false" },
    dwellMinutes: { type: "integer", nullable: true },
    speedLimitEnabled: { type: "boolean", defaultRaw: "false" },
    speedLimitKph: { type: "float", nullable: true },
    scheduleEnabled: { type: "boolean", defaultRaw: "false" },
    scheduleTimezone: { type: "string", length: 64, nullable: true },
    scheduleDays: { type: "json" },
    scheduleStartTime: { type: "string", length: 8, nullable: true },
    scheduleEndTime: { type: "string", length: 8, nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
});

export class GeofenceAssignmentRecord {
  zoneId!: string;
  vehicleId!: string;
  tenantId!: string;
  createdAt!: Date;
}

export const GeofenceAssignmentRecordSchema = new EntitySchema<GeofenceAssignmentRecord>({
  class: GeofenceAssignmentRecord,
  tableName: "fleet_geofence_vehicle_assignments",
  properties: {
    zoneId: { type: "string", primary: true },
    vehicleId: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    createdAt: { type: "datetime", defaultRaw: "now()" },
  },
});

export class GeofenceAlertReadRecord {
  id!: string;
  tenantId!: string;
  alertId!: string;
  readBy!: string;
  readAt!: Date;
  clearedAt?: Date | null;
}

export const GeofenceAlertReadRecordSchema = new EntitySchema<GeofenceAlertReadRecord>({
  class: GeofenceAlertReadRecord,
  tableName: "fleet_geofence_alert_reads",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { fieldName: "tenant_id", type: "string", length: 64, index: true },
    alertId: { fieldName: "alert_id", type: "string", length: 64, index: true },
    readBy: { fieldName: "read_by", type: "string", length: 64 },
    readAt: { fieldName: "read_at", type: "datetime", defaultRaw: "now()" },
    clearedAt: { fieldName: "cleared_at", type: "datetime", nullable: true },
  },
});

export class ZoneOccupancyRecord {
  id!: string;
  tenantId!: string;
  vehicleId!: string;
  zoneId!: string;
  enteredAt!: Date;
  dwellNotifiedAt?: Date | null;
  speedingNotifiedAt?: Date | null;
}

export const ZoneOccupancyRecordSchema = new EntitySchema<ZoneOccupancyRecord>({
  class: ZoneOccupancyRecord,
  tableName: "fleet_zone_occupancy",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleId: { type: "string", length: 64 },
    zoneId: { type: "string", length: 64 },
    enteredAt: { type: "datetime", defaultRaw: "now()" },
    dwellNotifiedAt: { type: "datetime", nullable: true },
    speedingNotifiedAt: { type: "datetime", nullable: true },
  },
  indexes: [
    // A vehicle is inside a zone once. The unique index is what stops a
    // duplicated position from recording a second entry.
    { properties: ["tenantId", "vehicleId", "zoneId"], options: { unique: true } },
    { properties: ["tenantId", "zoneId"] },
    { properties: ["enteredAt"] },
  ],
});
