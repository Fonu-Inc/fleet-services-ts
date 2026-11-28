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
const publicModel = ({modelId, manufacturer, model}: OnboardingStockModel) => ({modelId, manufacturer, model});

export function reviewOnboardingStock(requests: OriginalStockRequest[], models: OnboardingStockModel[], selections: StockSelection[]) {
  const available = new Map(models.map(m=>[m.modelId,m.available]));
  const take = (id: string, quantity: number) => {
    const free = available.get(id) ?? 0;
    const taken = Math.min(free,quantity);
    available.set(id,free-taken);
    return taken;
  };
  // Original orders have priority across *all* lines, before any substitute.
  const drafts = requests.map(r => ({r, originalNow:r.supported ? r.held+take(r.modelId,Math.max(0,r.quantity-r.held)) : 0}));
  const prefers = (r:OriginalStockRequest,m:OnboardingStockModel) => normalized(m.manufacturer)===normalized(r.manufacturer);
  const eligible = (r:OriginalStockRequest,m:OnboardingStockModel) => m.modelId!==r.modelId &&
    (!r.deviceType || normalized(m.deviceType ?? '')===normalized(r.deviceType)) &&
    r.features.every(feature=>m.features.includes(feature)) &&
    (!m.allowedUseCases.length || m.allowedUseCases.some(use=>normalized(use)===normalized(r.useCase)));
  const lines = drafts.map(({r,originalNow})=>{
    const gap=r.quantity-originalNow;
    const candidates=models.filter(m=>eligible(r,m)&&(available.get(m.modelId)??0)>0);
    const same=candidates.filter(m=>prefers(r,m));
    const options=gap>0 ? (same.length?same:candidates) : [];
    let waiting=gap;
    const replacements=selections.filter(s=>s.requestId===r.requestId).flatMap(selection=>{
      const model=options.find(m=>m.modelId===selection.modelId);
      if(!model) return [];
      const quantity=take(model.modelId,Math.min(waiting,selection.quantity));
      waiting-=quantity;
      return quantity ? [{...publicModel(model),quantity}] : [];
    });
    return { ...publicModel(r), requestId:r.requestId, requested:r.quantity, originalNow, waiting, replacements,
    };
  }).map((l,index)=>{
    const {r}=drafts[index]!;
    const candidates=l.requested===l.originalNow ? [] : models.filter(m=>eligible(r,m)).flatMap(m=>{
      const count=(available.get(m.modelId)??0)+(l.replacements.find(item=>item.modelId===m.modelId)?.quantity??0);
      return count ? [{...publicModel(m),available:count}] : [];
    });
    const same=candidates.filter(m=>normalized(m.manufacturer)===normalized(l.manufacturer));
    const options=same.length ? same : candidates;
    return {...l,options,alternativeKind:options.length ? (same.length ? 'models' as const : 'manufacturers' as const) : null};
  });
  const mix=lines.flatMap(l=>[
    ...(l.originalNow ? [{requestId:l.requestId,modelId:l.modelId,manufacturer:l.manufacturer,model:l.model,quantity:l.originalNow,replacement:false}] : []),
    ...l.replacements.map(r=>({...r,requestId:l.requestId,replacement:true})),
  ]);
  const fingerprint=createHash('sha256').update(JSON.stringify(lines.map(l=>[
    l.requestId,l.modelId,l.requested,l.originalNow,l.waiting,l.replacements.map(r=>[r.modelId,r.quantity]),
  ]))).digest('hex');
  return {lines,mix,fingerprint,deviceCount:mix.reduce((n,l)=>n+l.quantity,0)};
}
