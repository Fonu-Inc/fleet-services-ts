import { Inject, Injectable, Optional } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { resolveActorUser } from '@auth/session/application/use-cases/support/resolve-actor-user';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  PICKUP_LOCATION_REPOSITORY,
  type PickupLocationRepository,
} from '@auth/onboarding/domain/pickup-location.repository';
import { stageProgress } from '@auth/onboarding/domain/onboarding-stage';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
} from '@auth/installation/domain/installation-order.repository';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
} from '@auth/installation/domain/installer.repository';
import { INSTALLATION_SLOT_LABELS } from '@auth/installation/domain/installation-order';
import {
  INSTALLER_PHOTO_STORAGE,
  type InstallerPhotoStorage,
} from '@auth/installation/domain/ports/installer-photo-storage.port';
import { scheduledInstants, toFeedbackView } from './support/installation-job.views';
import { orderAddress } from '@auth/installation/domain/installation-address';
import { vehicleName } from './notify-customer-device-live.use-case';
import { JOB_DEVICE_LOOKUP, type JobDevice, type JobDeviceLookup } from '@auth/installation/domain/ports/job-device-lookup.port';

/** Whether a fitted unit's tracker is reporting, as the customer sees it. */
function connection(device: JobDevice | undefined) {
  if (!device || device.verificationStatus !== 'verified') return null;
  return { connected: device.heartbeat === 'online', lastSignalAt: device.lastSeen ?? null };
}

@Injectable()
export class GetInstallationStatusUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY)
    private readonly orders: InstallationOrderRepository,
    @Inject(INSTALLER_REPOSITORY)
    private readonly installers: InstallerRepository,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(INSTALLER_PHOTO_STORAGE) private readonly photos: InstallerPhotoStorage,
    @Inject(PICKUP_LOCATION_REPOSITORY) private readonly pickupLocations: PickupLocationRepository,
    @Optional() @Inject(JOB_DEVICE_LOOKUP) private readonly devices?: JobDeviceLookup,
  ) {}

  /** What the customer sees on the Get Started screen after logging in. */
  async execute(accessToken: string) {
    const actor = await resolveActorUser(
      accessToken,
      this.tokenService,
      this.users,
    );

    const order = await this.orders.findByTenantId(actor.tenantId);
    if (!order) {
      return {
        status: true,
        message: 'success',
        data: {
          order: null,
          installer: null,
          assignments: [],
          progress: [],
          pickup: await this.pickup(await this.applications.findLatestByTenantId(actor.tenantId)),
          feedback: null,
        },
      };
    }

    const [installer, assignments, application, feedback] = await Promise.all([
      order.installerId
        ? this.installers.findById(order.installerId)
        : Promise.resolve(null),
      this.orders.findAssignments(order.id),
      (order.applicationId ? this.applications.findById(order.applicationId) : Promise.resolve(null)),
      this.orders.findFeedback(order.id),
    ]);

    const vehicles = order.applicationId
      ? await this.applications.findVehiclesByApplicationId(order.applicationId)
      : order.stockInstallation?.vehicles ?? [];
    const names = new Map(vehicles.map((vehicle) => [vehicle.id, vehicleName(vehicle)]));
    const deviceIds = assignments.flatMap((assignment) => (assignment.fleetDeviceId ? [assignment.fleetDeviceId] : []));
    const [photoUrl, pickup, devices] = await Promise.all([
      this.photos.url(installer?.photoKey ?? null),
      this.pickup(application),
      deviceIds.length && this.devices ? this.devices.forTenant(order.tenantId, deviceIds) : Promise.resolve(null),
    ]);

    return {
      status: true,
      message: 'success',
      data: {
        order: {
          orderNumber: order.orderNumber,
          scheduledDate: order.scheduledDate.toISOString().slice(0, 10),
          timeSlot: order.timeSlot,
          timeSlotLabel: INSTALLATION_SLOT_LABELS[order.timeSlot],
          ...scheduledInstants(order),
          location: orderAddress(order),
          siteContactName: order.siteContactName,
          siteContactPhone: order.siteContactPhone,
          notes: order.notes,
          status: order.status,
          completedAt: order.completedAt?.toISOString() ?? null,
          deviceCount: assignments.length,
        },
        installer: installer
          ? {
              fullName: installer.fullName,
              team: installer.team,
              phoneNumber: installer.phoneNumber,
              email: installer.email,
              photoUrl,
            }
          : null,
        assignments: assignments.map((assignment) => ({
          deviceIndex: assignment.deviceIndex,
          vehicleId: assignment.vehicleId,
          vehicleName: names.get(assignment.vehicleId) ?? null,
          connection: connection(assignment.fleetDeviceId ? devices?.get(assignment.fleetDeviceId) : undefined),
        })),
        progress: application ? stageProgress(application.stage) : [],
        pickup,
        feedback: toFeedbackView(feedback),
      },
    };
  }

  /** The store the customer collects devices from. Only active stores are found; a retired one reads as none. */
  private async pickup(application: StoredOnboardingApplication | null) {
    const fulfilment = application?.fulfilment;
    if (fulfilment?.method !== 'pickup') return null;
    const location = await this.pickupLocations.findActiveById(fulfilment.pickupLocationId);
    if (!location) return null;
    return {
      name: location.name,
      type: /service cent(re|er)/i.test(location.name) ? 'Service Centre' : 'Connect Store',
      address: location.address,
      area: location.area,
      state: location.state,
      customerType: application!.applicantType,
    };
  }
}
