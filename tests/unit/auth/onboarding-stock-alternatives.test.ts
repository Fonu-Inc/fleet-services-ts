import { describe, expect, it } from 'vitest';
import { parseStockSelections, reviewOnboardingStock, type OnboardingStockModel, type OriginalStockRequest } from '@auth/device-stock/domain/onboarding-stock-alternatives';

const model = (modelId:string,manufacturer:string,available:number,extra:Partial<OnboardingStockModel>={}):OnboardingStockModel =>
  ({modelId,manufacturer,model:modelId,available,features:[],deviceType:'Tracker',allowedUseCases:[],...extra});
const request = (id='first',quantity=6,extra:Partial<OriginalStockRequest>={}):OriginalStockRequest =>
  ({...model('FMB920','Teltonika',0),requestId:id,held:0,quantity,useCase:'Vehicle tracking',supported:true,...extra});
const choice=(modelId:string,quantity:number,requestId='first')=>({requestId,modelId,quantity});

describe('live stock alternatives in public onboarding',()=>{
  it('keeps originals first, prefers same-manufacturer stock, and does not preselect',()=>{
    const review=reviewOnboardingStock([request()],[model('FMB920','Teltonika',2),model('FMC130','Teltonika',3),model('GV300','Queclink',6)],[]);
    expect(review.lines[0]).toMatchObject({originalNow:2,waiting:4,alternativeKind:'models',options:[{modelId:'FMC130',available:3}],replacements:[]});
    expect(review.mix).toMatchObject([{modelId:'FMB920',quantity:2,replacement:false}]);
  });
  it('falls back only to compatible, eligible, in-stock manufacturers',()=>{
    const review=reviewOnboardingStock([request('first',6,{features:['obd2']})],[
      model('FMC130','Teltonika',3,{features:['obd2'],allowedUseCases:['Fixed asset tracking']}),
      model('Other','Queclink',5,{deviceType:'Beacon',features:['obd2']}),
      model('Empty','Teltonika',0,{features:['obd2']}),
      model('GV300','Queclink',3,{features:['obd2']}),
    ],[choice('GV300',3)]);
    expect(review.lines[0]).toMatchObject({originalNow:0,waiting:3,alternativeKind:'manufacturers',replacements:[{modelId:'GV300',quantity:3}]});
    expect(review.mix).toMatchObject([{modelId:'GV300',quantity:3,replacement:true}]);
  });
  it('does not overbook physical stock across requests or change a reviewed mix silently',()=>{
    const requests=[request(),request('second')];
    const available=[model('GV300','Queclink',3)];
    const selected=[choice('GV300',2),choice('GV300',2,'second')];
    const before=reviewOnboardingStock(requests,available,selected);
    expect(before.deviceCount).toBe(3);
    expect(before.lines.map(l=>l.waiting)).toEqual([4,5]);
    expect(reviewOnboardingStock(requests,[model('GV300','Queclink',2)],selected).fingerprint).not.toBe(before.fingerprint);
    // New stock for a second original request must not be suggested as a replacement for the first.
    const originals=reviewOnboardingStock([request(),request('second',3,{...model('GV300','Queclink',0)})],available,selected);
    expect(originals.lines[0].options).toEqual([]);
    expect(originals.lines[1].originalNow).toBe(3);
  });
  it('preserves approved holds, hides options on full stock, and rejects invalid selections',()=>{
    const full=reviewOnboardingStock([request('first',6,{held:6})],[model('GV300','Queclink',10)],[]);
    expect(full.lines[0]).toMatchObject({originalNow:6,waiting:0,options:[],alternativeKind:null});
    expect(()=>parseStockSelections([choice('x',1),choice('x',2)])).toThrow('Invalid device selections');
    expect(()=>parseStockSelections([choice('x',1.5)])).toThrow('Invalid device selections');
    expect(()=>parseStockSelections([null])).toThrow('Invalid device selections');
    expect(()=>parseStockSelections({})).toThrow('Invalid device selections');
  });
});
