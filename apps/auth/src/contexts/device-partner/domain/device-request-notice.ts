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

export function requestedDevices(r: { quantity: number; manufacturer: string | null; model: string | null }): string {
  const name = [r.manufacturer, r.model].filter(Boolean).join(' ');
  if (name) return `${r.quantity} × ${name}`;
  return r.quantity === 1 ? '1 device' : `${r.quantity} devices`;
}

const pair = (manufacturer: string | null, model: string | null) =>
  manufacturer && model ? `${manufacturer.trim().toLowerCase()}|${model.trim().toLowerCase()}` : null;

/** Requests for a model the partner has approved and units of in stock. */
export function requestsForPartner(requests: WaitingDeviceRequest[], stocked: PartnerModel[]): WaitingDeviceRequest[] {
  const catalog = new Set(stocked.map((m) => m.catalogId).filter(Boolean));
  const names = new Set(stocked.map((m) => pair(m.manufacturer, m.model)));
  return requests.filter((r) => (r.stockModelId !== null && catalog.has(r.stockModelId)) || names.has(pair(r.manufacturer, r.model)));
}

export function deviceRequestNoticeMessage(r: WaitingDeviceRequest): string {
  return `${requestedDevices(r)} for ${r.requester}${r.pickupLocationName ? `, pickup ${r.pickupLocationName}` : ''}`;
}
