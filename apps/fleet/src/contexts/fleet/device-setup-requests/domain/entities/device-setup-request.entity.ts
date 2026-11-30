import {
  DEVICE_SETUP_REQUEST_STATUSES,
  canTransitionSetupRequest,
  setupRequestChargesView,
  type DeviceSetupRequestCharges,
  type DeviceSetupRequestStatus,
} from "@shared/devices";

export { DEVICE_SETUP_REQUEST_STATUSES, type DeviceSetupRequestStatus };

export const TRACKER_TYPES = ["hardwired", "obd", "asset"] as const;
export type TrackerType = (typeof TRACKER_TYPES)[number];

/**
 * Labels live with the values because the wording is part of the contract: an
 * installer reading "asset" and a customer reading "Battery / Portable" must be
 * talking about the same hardware.
 */
export const TRACKER_TYPE_OPTIONS: ReadonlyArray<{
  value: TrackerType;
  label: string;
  description: string;
}> = [
  {
    value: "obd",
    label: "OBD-II Plug & Play",
    description: "Plugs into the vehicle diagnostic port. No wiring, moved between vehicles easily.",
  },
  {
    value: "hardwired",
    label: "Hardwired",
    description: "Wired to the vehicle supply by an installer. Tamper resistant, needs a fitting appointment.",
  },
  {
    value: "asset",
    label: "Battery / Portable",
    description: "Self-powered. For trailers and assets with no supply to draw from.",
  },
];

export type SetupRequestTimelineEntry = {
  status: DeviceSetupRequestStatus;
  at: string;
  note?: string | null;
};

export type DeviceSetupRequestProps = {
  id: string;
  tenantId: string;
  requestedByUserId?: string | null;
  organisationName?: string | null;
  requestingEmail?: string | null;
  referenceNumber: string;
  /** Optional: the platform picks the hardware when it fulfils the request. */
  manufacturer?: string | null;
  model?: string | null;
  trackerType?: TrackerType | null;
  quantity: number;
  simRequired: boolean;
  carrierId?: string | null;
  planType?: string | null;
  bundleId?: string | null;
  vehicleId?: string | null;
  state?: string | null;
  city?: string | null;
  preferredDate?: string | null;
  preferredTime?: string | null;
  pickupLocationId?: string | null;
  useCase: string;
  notes?: string | null;
  status: DeviceSetupRequestStatus;
  timeline: SetupRequestTimelineEntry[];
  /** Installer fitting the devices, set from the platform queue. */
  assignedTo?: string | null;
  /** Priced by the platform at approval; null before. */
  charges?: DeviceSetupRequestCharges | null;
  /** Platform admin who approved or rejected, and why. */
  decidedBy?: string | null;
  decidedAt?: string | null;
  decisionReason?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreateDeviceSetupRequestInput = Omit<
  DeviceSetupRequestProps,
  | "status"
  | "timeline"
  | "createdAt"
  | "updatedAt"
  | "quantity"
  | "simRequired"
  | "assignedTo"
  | "charges"
  | "decidedBy"
  | "decidedAt"
  | "decisionReason"
> & {
  quantity?: number;
  simRequired?: boolean;
};

function nowIso(): string {
  return new Date().toISOString();
}

export class DeviceSetupRequest {
  private constructor(private readonly props: DeviceSetupRequestProps) {}

  static create(input: CreateDeviceSetupRequestInput): DeviceSetupRequest {
    const useCase = input.useCase?.trim();
    if (!input.id) throw new Error("setup request id is required");
    if (!input.tenantId) throw new Error("tenantId is required");
    if (!input.referenceNumber) throw new Error("referenceNumber is required");
    if (!useCase) throw new Error("useCase is required");
    if (input.trackerType && !TRACKER_TYPES.includes(input.trackerType)) {
      throw new Error(`invalid trackerType: ${input.trackerType}`);
    }
    const quantity = input.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error("quantity must be a positive integer");
    }
    const simRequired = input.simRequired ?? false;
    if (simRequired && !input.carrierId) {
      throw new Error("carrierId is required when a SIM is requested");
    }

    const at = nowIso();
    return new DeviceSetupRequest({
      id: input.id,
      tenantId: input.tenantId,
      requestedByUserId: input.requestedByUserId ?? null,
      organisationName: input.organisationName ?? null,
      requestingEmail: input.requestingEmail ?? null,
      referenceNumber: input.referenceNumber,
      manufacturer: input.manufacturer?.trim() || null,
      model: input.model?.trim() || null,
      trackerType: input.trackerType ?? null,
      quantity,
      simRequired,
      carrierId: input.carrierId ?? null,
      planType: input.planType?.trim() || null,
      bundleId: input.bundleId ?? null,
      vehicleId: input.vehicleId ?? null,
      state: input.state?.trim() || null,
      city: input.city?.trim() || null,
      preferredDate: input.preferredDate ?? null,
      preferredTime: input.preferredTime ?? null,
      pickupLocationId: input.pickupLocationId?.trim() || null,
      useCase,
      notes: input.notes?.trim() || null,
      status: "under_review",
      timeline: [{ status: "under_review", at }],
      assignedTo: null,
      charges: null,
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      createdAt: at,
      updatedAt: at,
    });
  }

  static fromPrimitives(props: DeviceSetupRequestProps): DeviceSetupRequest {
    return new DeviceSetupRequest(props);
  }

  get id(): string {
    return this.props.id;
  }

  get tenantId(): string {
    return this.props.tenantId;
  }

  get referenceNumber(): string {
    return this.props.referenceNumber;
  }

  get status(): DeviceSetupRequestStatus {
    return this.props.status;
  }

  canTransitionTo(next: DeviceSetupRequestStatus): boolean {
    return canTransitionSetupRequest(this.props.status, next);
  }

  get tenantIdValue(): string {
    return this.props.tenantId;
  }

  /**
   * The platform's decision. Recorded separately from a plain transition
   * because the queue has to say who decided and why, and a rejection with no
   * reason is not a decision the tenant can act on. Deciding the same way again is a no-op.
   */
  decide(
    next: Extract<DeviceSetupRequestStatus, "awaiting_payment" | "rejected">,
    decidedBy: string,
    reason?: string | null,
    extras: { charges?: DeviceSetupRequestCharges | null; note?: string | null } = {},
  ): DeviceSetupRequest {
    if (this.props.status === next) return this;
    if (!this.canTransitionTo(next)) throw this.refused(next);
    const trimmed = reason?.trim() || null;
    if (next === "rejected" && !trimmed) {
      throw new Error("a rejection needs a reason");
    }
    return this.move(next, extras.note !== undefined ? extras.note : trimmed, {
      decidedBy,
      decidedAt: nowIso(),
      decisionReason: trimmed,
      ...(extras.charges !== undefined ? { charges: extras.charges } : {}),
    });
  }

  /** Paid requests go to an installer; the platform names one, or auto-assignment already did. */
  startInstallation(installerId: string | null, note?: string | null): DeviceSetupRequest {
    if (this.props.status === "installation_in_progress") {
      if (!installerId || installerId === this.props.assignedTo) return this;
      throw this.refused("installation_in_progress");
    }
    if (!this.canTransitionTo("installation_in_progress")) throw this.refused("installation_in_progress");
    return this.move("installation_in_progress", note ?? null, installerId ? { assignedTo: installerId } : {});
  }

  /**
   * Payment clears the request for installation. A completed request goes back
   * when a further paid batch arrives. On a ready request a new note is recorded
   * (an admin confirming an auto-settled payment); the same note again is a no-op.
   */
  confirmPayment(note: string): DeviceSetupRequest {
    if (this.props.status === "ready_for_installation") {
      const last = [...this.props.timeline].reverse().find((t) => t.status === "ready_for_installation");
      if ((last?.note ?? null) === note) return this;
      return this.move("ready_for_installation", note);
    }
    if (this.props.status !== "awaiting_payment" && this.props.status !== "completed") {
      throw this.refused("ready_for_installation");
    }
    return this.move("ready_for_installation", note);
  }

  /** Stock installations can finish straight from ready, when the job was fitted without a separate start. */
  completeInstallation(note?: string | null): DeviceSetupRequest {
    if (this.props.status === "completed") return this;
    if (this.props.status !== "ready_for_installation" && this.props.status !== "installation_in_progress") {
      throw this.refused("completed");
    }
    return this.move("completed", note ?? null);
  }

  transitionTo(next: DeviceSetupRequestStatus, note?: string): DeviceSetupRequest {
    if (next === this.props.status) return this;
    if (!this.canTransitionTo(next)) throw this.refused(next);
    return this.move(next, note ?? null);
  }

  private move(next: DeviceSetupRequestStatus, note: string | null, extra: Partial<DeviceSetupRequestProps> = {}): DeviceSetupRequest {
    const at = nowIso();
    return new DeviceSetupRequest({
      ...this.props,
      ...extra,
      status: next,
      timeline: [...this.props.timeline, { status: next, at, note }],
      updatedAt: at,
    });
  }

  private refused(next: DeviceSetupRequestStatus): Error {
    return new Error(`invalid setup-request transition: ${this.props.status} -> ${next}`);
  }

  toPrimitives(): DeviceSetupRequestProps {
    return { ...this.props, timeline: this.props.timeline.map((t) => ({ ...t })) };
  }
}

/** The request as the tenant API answers it: charges in naira. */
export function setupRequestView(request: DeviceSetupRequest) {
  const props = request.toPrimitives();
  return { ...props, charges: setupRequestChargesView(props.charges) };
}

/** What the tenant's list search matches against. */
export function setupRequestSearchFields(p: DeviceSetupRequestProps): string[] {
  return [p.referenceNumber, p.manufacturer, p.model, p.useCase, p.status, p.vehicleId]
    .filter((value): value is string => Boolean(value));
}
