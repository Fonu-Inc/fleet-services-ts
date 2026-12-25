import type {
  OnboardingApplicantType,
  StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { slotWindow } from '@auth/installation/domain/installation-order';
import type { JobRow } from '@auth/installation/domain/installation-job.reader';
import type {
  InstallationVehicle,
  StoredChecklistTick,
  StoredDeviceAssignment,
  StoredInstallationEvidence,
  StoredInstallationFeedback,
  StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import type { StoredInstaller } from '@auth/installation/domain/installer.repository';
import type { JobDevice, JobDeviceLookup } from '@auth/installation/domain/ports/job-device-lookup.port';
import type { StoredSim } from '@auth/sims/domain/sim.repository';
import { toActionsView, toChecklistView, toCompletionView, toEvidenceView } from './job-execution.views';
import { orderAddress } from '@auth/installation/domain/installation-address';

export type DeviceIndex = Map<string, JobDevice>;

/** Reads a mutation already made and nothing it did changes, so the detail rebuild can skip them. */
export type JobKnown = { assignments?: StoredDeviceAssignment[]; devices?: DeviceIndex };

const CUSTOMER_TYPES: Record<OnboardingApplicantType, string> = {
  enterprise: 'Enterprise',
  owner_operator: 'Owner operator',
};

const SIM_ACTIVATION: Record<string, string> = {
  active: 'Activated',
  assigned: 'Activated',
  registered: 'Not activated',
  unassigned: 'Not activated',
  suspended: 'Suspended',
  deactivated: 'Deactivated',
};

const day = (date: Date) => date.toISOString().slice(0, 10);

/** The booking's slot as instants; the client formats them. */
export function scheduledInstants(order: StoredInstallationOrder) {
  const window = slotWindow(order.scheduledDate, order.timeSlot);
  return { scheduledAt: window.start.toISOString(), scheduledUntil: window.end.toISOString() };
}

function schedule(order: StoredInstallationOrder) {
  return { scheduledDate: day(order.scheduledDate), ...scheduledInstants(order) };
}

/**
 * Fleet devices for many jobs, one call per tenant. A tenant fleet could not
 * answer for simply has no devices in the index.
 */
export async function devicesForJobs(
  lookup: JobDeviceLookup,
  jobs: Array<{ tenantId: string; deviceId: string | null }>,
): Promise<DeviceIndex> {
  const byTenant = new Map<string, string[]>();
  for (const job of jobs) {
    if (job.deviceId) byTenant.set(job.tenantId, [...(byTenant.get(job.tenantId) ?? []), job.deviceId]);
  }
  const answers = await Promise.all(
    [...byTenant].map(([tenantId, ids]) => lookup.forTenant(tenantId, ids)),
  );
  return new Map(answers.flatMap((answer) => [...(answer ?? new Map())]));
}

export function toJobListItem(row: JobRow, devices: DeviceIndex) {
  const { order } = row;
  const device = row.firstFleetDeviceId ? devices.get(row.firstFleetDeviceId) : undefined;
  return {
    id: order.id,
    jobNumber: order.orderNumber,
    customer: row.customerName,
    customerEmail: row.customerEmail,
    tenantType: row.tenantType,
    siteContactName: order.siteContactName,
    siteContactPhone: order.siteContactPhone,
    firstVehicle: row.firstVehicle,
    firstDevice: device ? { manufacturer: device.manufacturer, model: device.model } : null,
    location: { city: order.city, state: order.state },
    vehicleCount: row.vehicleCount,
    deviceCount: row.deviceCount,
    ...schedule(order),
    status: order.status,
    createdAt: order.createdAt.toISOString(),
    startedAt: order.startedAt?.toISOString() ?? null,
    completedAt: order.completedAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
  };
}

export function jobPosition({ latitude, longitude }: StoredInstallationOrder) {
  return latitude == null || longitude == null ? null : { latitude, longitude };
}

/** True until the installer accepts, also once an ignored offer went overdue, was cancelled or had an issue reported. */
export function contactHeldBack(order: StoredInstallationOrder): boolean {
  const status = order.status === 'issue_reported' ? order.preExceptionStatus : order.status;
  if (status === 'assigned') return true;
  return !order.acceptedAt && !order.startedAt && (status === 'overdue' || status === 'cancelled');
}

/** A row on the installer's Installation Jobs tabs. */
export function toInstallerJobItem(row: JobRow, devices: DeviceIndex) {
  const { customer, location, ...item } = toJobListItem(row, devices);
  return {
    ...item,
    ...(contactHeldBack(row.order) ? { siteContactPhone: null, customerEmail: null } : {}),
    // The installer's history keeps one "finished" date for completed and cancelled jobs.
    completedAt: item.completedAt ?? item.cancelledAt,
    companyName: customer,
    address: row.order.addressLine,
    city: location.city,
    state: location.state,
    position: jobPosition(row.order),
  };
}

/** A dashboard card: an offer, today's job or an upcoming one. */
export function toDashboardJob(row: JobRow) {
  const { order } = row;
  const held = contactHeldBack(order);
  return {
    jobId: order.id,
    jobNumber: order.orderNumber,
    companyName: row.customerName,
    siteContactName: order.siteContactName,
    siteContactPhone: held ? null : order.siteContactPhone,
    siteContactEmail: held ? null : row.customerEmail,
    address: order.addressLine,
    city: order.city,
    state: order.state,
    position: jobPosition(order),
    ...scheduledInstants(order),
    status: order.status,
  };
}

function toVehicleView(vehicle: InstallationVehicle | undefined) {
  if (!vehicle) return null;
  return {
    id: vehicle.id,
    registrationNumber: vehicle.registrationNumber,
    vehicleType: vehicle.vehicleType,
    make: vehicle.make,
    model: vehicle.model,
    year: vehicle.year,
    engineNumber: vehicle.engineNumber ?? null,
    chassisNumber: vehicle.chassisNumber,
    colour: vehicle.color,
    engineCapacity: vehicle.engineCapacity ?? null,
    odometer: vehicle.odometerReading ?? null,
  };
}

function toSimView(sim: StoredSim | undefined) {
  if (!sim) return null;
  return {
    iccid: sim.iccid,
    imsi: sim.imsi,
    msisdn: sim.msisdn,
    carrier: sim.carrier,
    activationStatus: SIM_ACTIVATION[sim.status] ?? sim.status,
    network: sim.networkType,
  };
}

export type JobDetailParts = {
  order: StoredInstallationOrder;
  /** The list row's customer, which names owner operators by person and knows stock jobs' tenant type. */
  row?: Pick<JobRow, 'customerName' | 'customerEmail' | 'tenantType'> | null;
  application: StoredOnboardingApplication | null;
  assignments: StoredDeviceAssignment[];
  vehicles: InstallationVehicle[];
  devices: DeviceIndex;
  sims: StoredSim[];
  /** Null for an unassigned admin view; the installer portal always has one. */
  installer: StoredInstaller | null;
  ticks: StoredChecklistTick[];
  evidence: StoredInstallationEvidence[];
};

function toUnitView(assignment: StoredDeviceAssignment, parts: JobDetailParts) {
  const deviceId = assignment.fleetDeviceId;
  return {
    index: assignment.deviceIndex,
    vehicleId: assignment.vehicleId ?? null,
    vehicle: toVehicleView(parts.vehicles.find((v) => v.id === assignment.vehicleId)),
    device: deviceId ? (parts.devices.get(deviceId) ?? null) : null,
    sim: deviceId ? toSimView(parts.sims.find((s) => s.deviceId === deviceId)) : null,
  };
}

function completionOf(parts: JobDetailParts, units: ReturnType<typeof toUnitView>[], checklistCompleted: number) {
  return toCompletionView({
    order: parts.order,
    customer: parts.row?.customerName || (parts.application?.organizationName ?? parts.order.stockInstallation?.customerName ?? ''),
    installer: parts.installer?.fullName ?? '',
    vehicles: units.flatMap((unit) => (unit.vehicle ? [unit.vehicle.registrationNumber] : [])),
    devices: units.flatMap((unit) => (unit.device ? [`${unit.device.manufacturer} ${unit.device.model}`.trim()] : [])),
    checklistCompleted,
    evidenceCount: parts.evidence.length,
  });
}

function customerTypeOf(type: string | null | undefined) {
  return type && type in CUSTOMER_TYPES ? CUSTOMER_TYPES[type as OnboardingApplicantType] : null;
}

export function toJobDetail(parts: JobDetailParts) {
  const { order, application } = parts;
  const units = parts.assignments.map((assignment) => toUnitView(assignment, parts));
  const checklist = toChecklistView(parts.ticks);
  return {
    id: order.id,
    jobNumber: order.orderNumber,
    status: order.status,
    customer: {
      customerName: parts.row?.customerName || (application?.organizationName ?? order.stockInstallation?.customerName ?? ''),
      customerType: customerTypeOf(application?.applicantType ?? parts.row?.tenantType),
      contactName: order.siteContactName || null,
      phone: order.siteContactPhone,
      email: application?.businessEmail ?? order.stockInstallation?.contactEmail ?? order.stockInstallation?.customerEmail ?? null,
      address: orderAddress(order),
      position: jobPosition(order),
      notes: order.notes,
      ...schedule(order),
    },
    installer: parts.installer
      ? {
          id: parts.installer.id,
          code: parts.installer.code,
          fullName: parts.installer.fullName,
          phoneNumber: parts.installer.phoneNumber,
          email: parts.installer.email,
          city: parts.installer.city,
          state: parts.installer.state,
          capabilities: parts.installer.capabilities,
        }
      : null,
    units,
    checklist,
    evidence: parts.evidence.map(toEvidenceView),
    notes: order.installerNotes,
    completion: completionOf(parts, units, checklist.completed),
    actions: toActionsView(order, parts.assignments, checklist.completed),
  };
}

export function toFeedbackView(feedback: StoredInstallationFeedback | null) {
  return feedback ? { rating: feedback.rating, comment: feedback.comment, submittedAt: feedback.submittedAt.toISOString() } : null;
}
