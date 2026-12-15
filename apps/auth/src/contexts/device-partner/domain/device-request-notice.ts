export type WaitingDeviceRequest = {
  id: string;
  referenceNumber: string;
  requester: string;
  quantity: number;
  manufacturer: string | null;
  model: string | null;
  pickupLocationName: string | null;
  /** The catalog model the platform reviewed the request against, when it has one. */
  stockModelId: string | null;
  createdAt: Date;
};

type PartnerModel = { catalogId: string | null; manufacturer: string; model: string };
type RequestedModel = { stockModelId: string | null; manufacturer: string | null; model: string | null };

export function requestedDevices(r: { quantity: number; manufacturer: string | null; model: string | null }): string {
  const name = [r.manufacturer, r.model].filter(Boolean).join(' ');
  if (name) return `${r.quantity} × ${name}`;
  return r.quantity === 1 ? '1 device' : `${r.quantity} devices`;
}

const pair = (manufacturer: string | null, model: string | null) =>
  manufacturer && model ? `${manufacturer.trim().toLowerCase()}|${model.trim().toLowerCase()}` : null;

/** The partner models that can fill a request: same catalog model, or the same manufacturer and model. */
export function modelsFor<M extends PartnerModel>(request: RequestedModel, models: M[]): M[] {
  const name = pair(request.manufacturer, request.model);
  return models.filter((m) => (request.stockModelId !== null && m.catalogId === request.stockModelId) || (name !== null && pair(m.manufacturer, m.model) === name));
}

/** Requests for a model the partner has approved and units of in stock. */
export function requestsForPartner<R extends RequestedModel>(requests: R[], stocked: PartnerModel[]): R[] {
  return requests.filter((r) => modelsFor(r, stocked).length > 0);
}

export function deviceRequestNoticeMessage(r: WaitingDeviceRequest): string {
  return `${requestedDevices(r)} for ${r.requester}${r.pickupLocationName ? `, pickup ${r.pickupLocationName}` : ''}`;
}

export type StockedPartnerModel = PartnerModel & { partnerId: string };

/** Partners that can fill a request: an approved matching model with units free. */
export function candidatePartners(request: RequestedModel, stocked: StockedPartnerModel[]): string[] {
  return [...new Set(modelsFor(request, stocked).map((m) => m.partnerId))];
}
