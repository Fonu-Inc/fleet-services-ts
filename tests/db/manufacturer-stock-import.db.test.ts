import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { ManufacturerStockImportService } from '@auth/device-stock/application/services/manufacturer-stock-import.service';
import { MikroDeviceModelCatalogRepository } from '@auth/device-catalog/infrastructure/persistence/mikro-device-model-catalog.repository';
import { isLuhnValid } from '@shared/devices';
import { dbEnabled, getConfig, getOrm } from './helper';
import { fleetSync, sqlFleetStock } from './fleet-stock.fake';
import { ManufacturerStockImportRepository } from "@auth/device-stock/infrastructure/persistence/manufacturer-stock-import.repository";

const header='manufacturer,model,protocol_type,default_port,supports_obd,supports_fuel,supports_sos,status,config_instructions,initial_stock_quantity,imei';
const imei=()=>{
  const body=(BigInt('0x'+randomUUID().replaceAll('-',''))%10n**14n).toString().padStart(14,'0');
  return [...'0123456789'].map(d=>body+d).find(isLuhnValid)!;
};
const csv=(model:string,ids:string[],maker='TrackerKing',settings='tcp,5001,true,false,false,supported,First settings')=>
  [header,...ids.map(i=>`${maker},${model},${settings},${ids.length},${i}`)].join('\n');

describe.skipIf(!dbEnabled)('manufacturer stock CSV (PostgreSQL)',()=>{
  let orm:Awaited<ReturnType<typeof getOrm>>;
  let service:ManufacturerStockImportService;
  let stock:DeviceStockWaitlistRepository;
  let fleet:ReturnType<typeof sqlFleetStock>;
  const model='EC33B-'+randomUUID().slice(0,8);
  const ids=[imei(),imei()];
  const actor='test-staff';
  beforeAll(async()=>{
    orm=await getOrm();
    await orm.em.getConnection().execute(`create table if not exists fleet_devices (
      id varchar(255) primary key, imei varchar(32) not null unique, manufacturer varchar(64) not null, model varchar(64) not null,
      firmware_version varchar(32) not null, tenant_id varchar(64) not null, status varchar(32) not null,
      lifecycle_status varchar(32) not null, vehicle_id varchar(64), hold_cause varchar(16), held_at timestamptz, assigned_at timestamptz,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now()
    )`);
    fleet=sqlFleetStock((sql,params)=>orm.em.getConnection().execute(sql,params as unknown[]));
    stock=new DeviceStockWaitlistRepository({db:getConfig(),persistence:{backend:'mikro-orm'}} as never,fleet,{} as never,
      fleetSync({db:getConfig(),persistence:{backend:'mikro-orm'}},fleet,{} as never));
    const config={db:getConfig(),persistence:{backend:'mikro-orm'}} as never;
    service=new ManufacturerStockImportService(stock,fleet,new MikroDeviceModelCatalogRepository(config),new ManufacturerStockImportRepository());
  });
  afterAll(async()=>{await orm?.close();});
  const run=(sql:string,params:unknown[]=[])=>orm.em.getConnection().execute(sql,params);
  const upload=async (content:string)=>{
    const preview=await service.preview(content);
    expect(preview.canUpload).toBe(true);
    return service.commit(content,preview.fingerprint,actor);
  };


  it('enforces the normalized manufacturer/model pair in SQL, while allowing the same model under a different manufacturer', async () => {
    const entry='Pair-'+randomUUID().slice(0,8);
    const write=(manufacturer:string, modelName:string)=>run(
      "insert into system_device_models (id,manufacturer,model,protocol_type,status,created_by_user_id) values (?,?,?,'TCP','supported',?)",
      [randomUUID(),manufacturer,modelName,actor],
    );
    await write('TrackerKing',entry);
    await expect(write(' trackerKING ',` ${entry.toLowerCase()} `))
      .rejects.toThrow(/system_device_models_normalized_pair_unique/);
    await write('Other manufacturer',entry);
    expect(await run('select count(*)::int as total from system_device_models where model=?',[entry]))
      .toEqual([{total:2}]);
  });

  it('rejects new models with one unit or duplicates, and atomically creates a valid two-unit model',async()=>{
    const single=csv(model,[ids[0]]);
    for(const bad of [single,csv(model,[ids[0],ids[0]])]){
      const preview=await service.preview(bad);
      expect(preview.canUpload).toBe(false);
      await expect(service.commit(bad,preview.fingerprint,actor)).rejects.toThrow(/preview again/);
    }
    expect(await run('select id from system_device_models where model=?',[model])).toEqual([]);
    expect(await run('select id from fleet_devices where model=?',[model])).toEqual([]);
    expect(await upload(csv(model,ids))).toMatchObject([{mode:'new',added:2,available:2}]);
    expect(await run('select protocol_type, supported_features from system_device_models where model=?',[model]))
      .toEqual([{protocol_type:'TCP',supported_features:['obd2']}]);
  });

  it('case-insensitively restocks an existing model with one unit and preserves its settings',async()=>{
    const restock=csv(model.toLowerCase(),[imei()],'trackerKING','udp,9999,false,true,true,blocked,Changed settings');
    const preview=await service.preview(restock);
    expect(preview.groups).toMatchObject([{manufacturer:'TrackerKing',model,mode:'restock',quantity:1,currentAvailable:2,projectedAvailable:3}]);
    expect(await service.commit(restock,preview.fingerprint,actor)).toMatchObject([{mode:'restock',added:1,available:3}]);
    expect(await run('select protocol_type, default_port, status from system_device_models where model=?',[model]))
      .toEqual([{protocol_type:'TCP',default_port:5001,status:'supported'}]);
    const repeat=await service.preview(restock);
    expect(repeat).toMatchObject({canUpload:false,issueCount:0,groups:[{skipped:1,newUnits:0}]});
  });

  it('validates declared row count before skipping IMEIs, and rejects stale concurrent confirmation',async()=>{
    const next=imei();
    const combined=csv(model,[ids[0],next]);
    const preview=await service.preview(combined);
    expect(preview).toMatchObject({canUpload:true,groups:[{quantity:2,skipped:1,newUnits:1}]});
    const responses=await Promise.allSettled([service.commit(combined,preview.fingerprint,actor),service.commit(combined,preview.fingerprint,actor)]);
    expect(responses.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
    expect(await run('select count(*)::int total from fleet_devices where imei=?',[next])).toEqual([{total:1}]);
  });

  it('reports a single restocked unit held for an older waitlist without counting it as available',async()=>{
    const holdModel='WAIT-'+randomUUID().slice(0,8);
    const id=randomUUID();
    await run("insert into system_device_models (id,manufacturer,model,protocol_type,status,created_by_user_id) values (?,'TrackerKing',?,'TCP','supported',?)",[id,holdModel,actor]);
    await stock.atomic(tx=>stock.insert({id:randomUUID(),tenant_id:'test-waiting',application_id:null,reference:'TEST',organisation:'Test',email:'test@example.test',catalog_id:id,requested:1},true,tx));
    expect(await upload(csv(holdModel,[imei()]))).toMatchObject([{mode:'restock',added:1,held:1,available:0}]);
  });

  it('removes an already-created model if fleet imports none of its devices',async()=>{
    const failureModel='ROLLBACK-'+randomUUID().slice(0,8);
    await run(`alter table fleet_devices add constraint force_inventory_rollback check (model not like 'ROLLBACK-%')`);
    try {
      const content=csv(failureModel,[imei(),imei()]);
      const preview=await service.preview(content);
      expect(preview.canUpload).toBe(true);
      await expect(service.commit(content,preview.fingerprint,actor)).rejects.toThrow();
      expect(await run('select id from system_device_models where model=?',[failureModel])).toEqual([]);
    } finally {
      await run('alter table fleet_devices drop constraint force_inventory_rollback');
    }
  });
});
