import { Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import {
  BEHAVIOR_EVENT_REPOSITORY,
  BEHAVIOR_WINDOW_DAYS,
  dimensionWeightPercents,
  scoreBehaviorEvents,
  type BehaviorEventRepository,
} from "../../domain/driver-behavior";
import {
  FATIGUE_ANALYSIS_REPOSITORY,
  type FatigueAnalysisRepository,
} from "../../domain/driver-fatigue";
import {
  DRIVER_CONSENT_REPOSITORY,
  canSendOn,
  type ConsentChannel,
  type DriverConsentRepository,
} from "../../domain/driver-consent.repository";
import { DRIVER_REPOSITORY, type DriverRepository } from "../../domain/repositories/driver.repository";
import {
  DISPATCH_JOBS_READER,
  type DispatchJobsReader,
} from "../../../dispatch/domain/ports/dispatch-jobs-reader.port";
import { ALERT_REPOSITORY, type AlertRepository } from "../../../alerts/domain/alert.repository";
import { LICENCE_EXPIRING_WITHIN_DAYS, type LicenceState } from "../../domain/driver-roster";
import { EnabledBehaviorTypes } from "../../../../../behavior-event-gate";

const TRIP_HISTORY_LIMIT = 20;
const RECENT_EVENT_LIMIT = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class DriverDetailUseCase {
  constructor(
    @Inject(DRIVER_REPOSITORY) private readonly drivers: DriverRepository,
    @Inject(BEHAVIOR_EVENT_REPOSITORY) private readonly events: BehaviorEventRepository,
    @Inject(FATIGUE_ANALYSIS_REPOSITORY) private readonly fatigue: FatigueAnalysisRepository,
    @Inject(DRIVER_CONSENT_REPOSITORY) private readonly consents: DriverConsentRepository,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Inject(ALERT_REPOSITORY) private readonly alerts: AlertRepository,
    @Optional() @Inject(EnabledBehaviorTypes) private readonly enabled?: Pick<EnabledBehaviorTypes, "forTenant">,
  ) {}

  async execute(tenantId: string, driverId: string) {
    const driver = await this.drivers.findById(driverId, tenantId);
    if (!driver) throw new NotFoundException("Driver not found");

    const since = new Date(Date.now() - BEHAVIOR_WINDOW_DAYS * DAY_MS);
    const [events, latestFatigue, consents, jobs, alerts, enabled] = await Promise.all([
      this.events.findAll(tenantId, { driverId, since, limit: null }),
      this.fatigue.findLatestForDriver(tenantId, driverId),
      this.consents.findAllForDriver(tenantId, driverId),
      this.dispatchJobs.listJobs(tenantId),
      this.alerts.findAll(tenantId),
      this.enabled?.forTenant(tenantId),
    ]);

    const scores = scoreBehaviorEvents(events, enabled);
    const weights = dimensionWeightPercents(scores.dimensions);
    // A dimension with no events behind it is unknown, not a clean 100.
    const dimension = (score: number) => (events.length > 0 ? score : null);
    const driverJobs = jobs.filter((job) => job.assignedDriverId === driverId);
    const trips = driverJobs.filter((job) => job.status !== "cancelled");
    const timed = trips.filter((job) => job.punctuality?.onTime != null);
    const onTime = timed.filter((job) => job.punctuality?.onTime === true).length;
    const jobIds = new Set(driverJobs.map((job) => job.id));
    // Only alerts this driver is answerable for: raised on one of their jobs, or
    // on a vehicle while they were the one assigned to it.
    const driverAlerts = alerts.filter(
      (alert) =>
        (alert.status === "open" || alert.status === "escalated") &&
        (alert.driverId === driverId || (alert.jobId !== null && jobIds.has(alert.jobId))),
    );

    return {
      driver: {
        id: driver.id,
        name: driver.name,
        phone: driver.phone ?? null,
        email: driver.email ?? null,
        status: driver.status,
        preferredChannel: driver.communicationPreference,
        totalTrips: trips.length,
        completedTrips: trips.filter((job) => job.status === "delivered" || job.status === "completed").length,
      },
      header: {
        behaviorScore: scores.overall,
        fatigueScore: latestFatigue?.score ?? null,
        openAlerts: driverAlerts.length,
      },
      // The score is shown with its inputs rather than as a bare number: an
      // operator asked to act on a score needs to see what produced it.
      scoreBreakdown: {
        overall: scores.overall,
        eventsRecorded: events.length,
        windowDays: BEHAVIOR_WINDOW_DAYS,
        // Only habits whose violation type is switched on; the weights are shared out among them.
        dimensions: ([
          { key: "braking", label: "Braking", weightPercent: weights.braking, score: dimension(scores.braking), events: scores.counts.hardBrake },
          { key: "speed", label: "Speed control", weightPercent: weights.speed, score: dimension(scores.speed), events: scores.counts.speeding },
          { key: "acceleration", label: "Acceleration", weightPercent: weights.acceleration, score: dimension(scores.acceleration), events: scores.counts.hardAccel },
          { key: "cornering", label: "Cornering", weightPercent: weights.cornering, score: dimension(scores.cornering), events: scores.counts.sharpTurn },
        ] as const).filter((row) => scores.dimensions.includes(row.key)),
      },
      recentEvents: events.slice(0, RECENT_EVENT_LIMIT).map((event) => ({
        id: event.id,
        type: event.type,
        severity: event.severity,
        speedKph: event.speedKph,
        occurredAt: event.occurredAt.toISOString(),
      })),
      punctuality: {
        tripsTimed: timed.length,
        onTime,
        onTimePercent: timed.length > 0 ? Math.round((onTime / timed.length) * 100) : null,
      },
      contact: {
        phone: driver.phone ?? null,
        email: driver.email ?? null,
        preferredChannel: driver.communicationPreference,
        consent: {
          whatsapp: presentConsent(consents, "whatsapp"),
          sms: presentConsent(consents, "sms"),
        },
      },
      license: buildLicense(driver.licenseNumber, driver.licenseExpiryDate ?? null),
      safety: {
        behaviorScore: scores.overall,
        criticalEvents: scores.counts.critical,
        fatigueScore: latestFatigue?.score ?? null,
        fatigueRisk: latestFatigue?.riskLevel ?? null,
        fatigueDataQuality: latestFatigue?.dataQuality ?? null,
      },
      trips: driverJobs
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, TRIP_HISTORY_LIMIT)
        .map((job) => ({
          jobId: job.id,
          reference: job.reference,
          status: job.status,
          pickupAddress: job.pickupAddress,
          dropoffAddress: job.dropoffAddress,
          amountNgn: job.amountNgn,
          completedAt: job.punctuality?.completedAt ?? null,
          onTime: job.punctuality?.onTime ?? null,
          createdAt: job.createdAt,
        })),
    };
  }
}

function presentConsent(
  consents: Array<{ channel: string; state: string; requestedAt: Date | null; respondedAt: Date | null }>,
  channel: ConsentChannel,
) {
  const consent = consents.find((entry) => entry.channel === channel);
  const state = (consent?.state ?? "unknown") as Parameters<typeof canSendOn>[1];
  return {
    channel,
    state,
    canSend: canSendOn(channel, state),
    requestedAt: consent?.requestedAt?.toISOString() ?? null,
    respondedAt: consent?.respondedAt?.toISOString() ?? null,
  };
}

/**
 * Days until expiry is negative once a licence has lapsed, which is what the
 * screen shows. A licence with no recorded expiry is unknown, not valid.
 */
export function buildLicense(licenseNumber: string, expiryDate: string | null) {
  if (!expiryDate) {
    return { licenseNumber, expiryDate: null, daysUntilExpiry: null, state: "unknown" as const };
  }

  const expiry = Date.parse(expiryDate);
  if (!Number.isFinite(expiry)) {
    return { licenseNumber, expiryDate, daysUntilExpiry: null, state: "unknown" as const };
  }

  const daysUntilExpiry = Math.ceil((expiry - Date.now()) / DAY_MS);
  const state: LicenceState = daysUntilExpiry < 0 ? "expired" : daysUntilExpiry <= LICENCE_EXPIRING_WITHIN_DAYS ? "expiring" : "valid";
  return { licenseNumber, expiryDate, daysUntilExpiry, state };
}
