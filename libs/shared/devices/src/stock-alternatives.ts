import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';

export type StockSelection = { requestId: string; modelId: string; quantity: number };
export type OnboardingStockModel = {
  modelId: string; manufacturer: string; model: string; available: number;
  deviceType: string | null; features: string[]; allowedUseCases: string[];
};
export type OriginalStockRequest = OnboardingStockModel & {
  requestId: string; quantity: number; held: number; useCase: string; supported: boolean;
};

export function parseStockSelections(input: unknown): StockSelection[] {
  if (!Array.isArray(input) || input.length > 500) throw new BadRequestException('Invalid device selections');
  const seen = new Set<string>();
  return input.map((item) => {
    const { requestId, modelId, quantity } = item ?? {};
    const key = JSON.stringify([requestId, modelId]);
    if (typeof requestId !== 'string' || !requestId.length || requestId.length > 64 ||
      typeof modelId !== 'string' || !modelId.length || modelId.length > 255 ||
      !Number.isInteger(quantity) || quantity < 1 || quantity > 500 || seen.has(key)) {
      throw new BadRequestException('Invalid device selections');
    }
    seen.add(key);
    return { requestId, modelId, quantity };
  }).sort((a,b) => a.requestId.localeCompare(b.requestId) || a.modelId.localeCompare(b.modelId));
}

const normalized = (value: string) => value.trim().toLowerCase();
const publicModel = ({ modelId, manufacturer, model }: OnboardingStockModel) => ({ modelId, manufacturer, model });
const sameMaker = (a: { manufacturer: string }, b: { manufacturer: string }) =>
  normalized(a.manufacturer) === normalized(b.manufacturer);

function eligible(request: OriginalStockRequest, model: OnboardingStockModel): boolean {
  return (
    model.modelId !== request.modelId &&
    (!request.deviceType || normalized(model.deviceType ?? '') === normalized(request.deviceType)) &&
    request.features.every((feature) => model.features.includes(feature)) &&
    (!model.allowedUseCases.length || model.allowedUseCases.some((use) => normalized(use) === normalized(request.useCase)))
  );
}

export function reviewOnboardingStock(requests: OriginalStockRequest[], models: OnboardingStockModel[], selections: StockSelection[]) {
  const available = new Map(models.map((model) => [model.modelId, model.available]));
  const take = (modelId: string, quantity: number) => {
    const free = available.get(modelId) ?? 0;
    const taken = Math.min(free, quantity);
    available.set(modelId, free - taken);
    return taken;
  };

  // Original orders take stock across every line before any substitute does.
  const originals = requests.map((request) =>
    request.supported ? request.held + take(request.modelId, Math.max(0, request.quantity - request.held)) : 0,
  );

  const chosen = requests.map((request, index) => {
    const originalNow = originals[index]!;
    let waiting = request.quantity - originalNow;
    const candidates = models.filter((model) => eligible(request, model) && (available.get(model.modelId) ?? 0) > 0);
    const same = candidates.filter((model) => sameMaker(request, model));
    const options = waiting > 0 ? (same.length ? same : candidates) : [];
    const replacements = selections
      .filter((selection) => selection.requestId === request.requestId)
      .flatMap((selection) => {
        const model = options.find((option) => option.modelId === selection.modelId);
        if (!model) return [];
        const quantity = take(model.modelId, Math.min(waiting, selection.quantity));
        waiting -= quantity;
        return quantity ? [{ ...publicModel(model), quantity }] : [];
      });
    return { ...publicModel(request), requestId: request.requestId, requested: request.quantity, originalNow, waiting, replacements };
  });

  // Offered once every selection has been taken, so availability is final.
  const lines = chosen.map((line, index) => {
    const request = requests[index]!;
    const candidates =
      line.requested === line.originalNow
        ? []
        : models
            .filter((model) => eligible(request, model))
            .flatMap((model) => {
              const kept = line.replacements.find((item) => item.modelId === model.modelId)?.quantity ?? 0;
              const count = (available.get(model.modelId) ?? 0) + kept;
              return count ? [{ ...publicModel(model), available: count }] : [];
            });
    const same = candidates.filter((model) => sameMaker(line, model));
    const options = same.length ? same : candidates;
    const alternativeKind = options.length ? (same.length ? ('models' as const) : ('manufacturers' as const)) : null;
    return { ...line, options, alternativeKind };
  });

  const mix = lines.flatMap((line) => [
    ...(line.originalNow
      ? [{ requestId: line.requestId, modelId: line.modelId, manufacturer: line.manufacturer, model: line.model, quantity: line.originalNow, replacement: false }]
      : []),
    ...line.replacements.map((replacement) => ({ ...replacement, requestId: line.requestId, replacement: true })),
  ]);
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify(
        lines.map((line) => [
          line.requestId,
          line.modelId,
          line.requested,
          line.originalNow,
          line.waiting,
          line.replacements.map((replacement) => [replacement.modelId, replacement.quantity]),
        ]),
      ),
    )
    .digest('hex');
  return { lines, mix, fingerprint, deviceCount: mix.reduce((total, line) => total + line.quantity, 0) };
}
