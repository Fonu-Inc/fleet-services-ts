import type { JobDevice } from './ports/job-device-lookup.port';
import type { StoredDeviceAssignment } from './installation-order.repository';

export function matchesOrderedModel(unit:StoredDeviceAssignment,device?:JobDevice) {
  if(!unit.expectedModel) return true;
  const key=(value:string|null|undefined)=>(value??'').trim().toLowerCase();
  return !!device && key(device.manufacturer)===key(unit.expectedManufacturer) && key(device.model)===key(unit.expectedModel);
}

/** Fits free devices to the unbound units in unit order; whichever side is longer keeps its extras. */
export function pairUnitsWithDevices(
  units: StoredDeviceAssignment[],
  freeDeviceIds: string[],
  devices?: ReadonlyMap<string,JobDevice> | null,
): StoredDeviceAssignment[] {
  const free = [...new Set(freeDeviceIds)];
  return units.filter(unit=>!unit.fleetDeviceId)
    .sort((a,b)=>Number(!!b.expectedModel)-Number(!!a.expectedModel)||a.deviceIndex-b.deviceIndex)
    .flatMap(unit=>{
      const index=free.findIndex(id=>matchesOrderedModel(unit,devices?.get(id)));
      return index<0 ? [] : [{...unit,fleetDeviceId:free.splice(index,1)[0]}];
    });
}
