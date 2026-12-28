export type ChosenUnitsProblem =
  | { kind: 'count'; message: string }
  | { kind: 'not_owned'; message: string }
  | { kind: 'wrong_model'; message: string }
  | { kind: 'unavailable'; message: string };

export type OwnUnit = { imei: string; modelId: string; state: string };

/** The IMEIs a partner picked for a request, checked against its own units before any stock is held; with `fillRest` the system adds the rest. */
export function chosenUnitsProblem(
  request: { quantity: number; waitForRemainder: boolean },
  imeis: string[],
  own: OwnUnit[],
  modelIds: Set<string>,
  fillRest = false,
): ChosenUnitsProblem | null {
  const picked = [...new Set(imeis)];
  if (picked.length !== imeis.length) return { kind: 'count', message: 'Pick each unit once' };
  if (!picked.length && !fillRest) return { kind: 'count', message: 'Pick the units to send this customer' };
  if (picked.length > request.quantity) return { kind: 'count', message: `This request is for ${request.quantity} unit${request.quantity === 1 ? '' : 's'}` };
  if (picked.length < request.quantity && !request.waitForRemainder && !fillRest) {
    return { kind: 'count', message: `Pick ${request.quantity} units: this customer did not agree to wait for the rest` };
  }
  const byImei = new Map(own.map((u) => [u.imei, u]));
  const missing = picked.filter((i) => !byImei.has(i));
  if (missing.length) return { kind: 'not_owned', message: `Not one of your units: ${missing.join(', ')}` };
  const wrong = picked.filter((i) => !modelIds.has(byImei.get(i)!.modelId));
  if (wrong.length) return { kind: 'wrong_model', message: `Not the model this customer asked for: ${wrong.join(', ')}` };
  const busy = picked.filter((i) => byImei.get(i)!.state !== 'available');
  if (busy.length) return { kind: 'unavailable', message: `No longer in stock: ${busy.join(', ')}` };
  return null;
}
