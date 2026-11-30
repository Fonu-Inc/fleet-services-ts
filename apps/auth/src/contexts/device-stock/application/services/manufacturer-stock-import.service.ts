import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { tableExists } from '@shared/db';
import { DeviceStockWaitlistRepository } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { freePlatformStockSql } from '../../infrastructure/persistence/free-platform-stock.sql';
import { manufacturerStockKey, parseManufacturerStockCsv, type ManufacturerStockGroup } from '../support/manufacturer-stock-csv';

type Tx = Parameters<Parameters<DeviceStockWaitlistRepository['atomic']>[0]>[0];
type Catalog = {id:string;manufacturer:string;model:string;status:string};
type Group = {input:ManufacturerStockGroup; catalog:Catalog|undefined; fresh:string[]};
const chunks = <T>(list:T[], size:number) => Array.from({length:Math.ceil(list.length/size)},(_,i)=>list.slice(i*size,(i+1)*size));

@Injectable()
export class ManufacturerStockImportService {
  constructor(@Inject(DeviceStockWaitlistRepository) private readonly stock:DeviceStockWaitlistRepository) {}

  private async stockCounts(tx:Tx, groups:Group[]) {
    const keys = groups.map(({input})=>{const [manufacturer,model]=JSON.parse(input.key) as [string,string]; return {manufacturer,model};});
    const rows=await tx.execute<{manufacturer:string;model:string;available:number}[]>(`select lower(trim(d.manufacturer)) manufacturer,lower(trim(d.model)) model,
      count(*)::int available from fleet_devices d
      join jsonb_to_recordset(?::jsonb) k(manufacturer text,model text) on k.manufacturer=lower(trim(d.manufacturer)) and k.model=lower(trim(d.model))
      where ${freePlatformStockSql('d')} group by 1,2`,[JSON.stringify(keys),SYSTEM_TENANT_ID]);
    return new Map(rows.map(r=>[manufacturerStockKey(r.manufacturer,r.model),r.available]));
  }

  private async review(tx:Tx, content:string, parsed:ReturnType<typeof parseManufacturerStockCsv>) {
    if(!(await tableExists(tx.getConnection(),'fleet_devices'))) throw new ServiceUnavailableException('Device inventory is not available');
    const catalog=await tx.execute<Catalog[]>('select id, manufacturer, model, status from system_device_models order by id');
    const byKey=new Map<string,Catalog[]>();
    for(const model of catalog) {
      const key=manufacturerStockKey(model.manufacturer,model.model);
      byKey.set(key,[...(byKey.get(key)??[]),model]);
    }
    const imeis=parsed.groups.flatMap(g=>g.units.map(u=>u.imei));
    const existing=new Set((await tx.execute<{imei:string}[]>(`select distinct imei from fleet_devices
      where imei in (select jsonb_array_elements_text(?::jsonb))`,[JSON.stringify(imeis)])).map(d=>d.imei));
    const issues=[...parsed.issues];
    const groups:Group[]=parsed.groups.map(input=>{
      const matches=byKey.get(input.key)??[];
      const fresh=input.units.filter(u=>!existing.has(u.imei)).map(u=>u.imei);
      if(matches.length>1) issues.push({line:input.units[0].line,reason:'More than one catalog entry matches this manufacturer and model'});
      if(!matches.length&&fresh.length<2) issues.push({line:input.units[0].line,reason:'A new model needs at least two valid, unregistered IMEIs'});
      return {input,catalog:matches[0],fresh};
    });
    const counts=await this.stockCounts(tx,groups);
    const fingerprint=createHash('sha256').update(content).update(JSON.stringify(groups.map(g=>[g.catalog?.id??null,g.catalog?.status??null,g.fresh]))).digest('hex');
    const view=groups.map(({input,catalog,fresh})=>{
      const current=counts.get(input.key)??0;
      const sellable=(catalog?.status??input.status)==='supported';
      return {
        manufacturer:catalog?.manufacturer??input.manufacturer,model:catalog?.model??input.model,
        mode:catalog?'restock' as const:'new' as const, quantity:input.quantity,
        newUnits:fresh.length,skipped:input.units.length-fresh.length,
        currentAvailable:catalog&&sellable?current:0,projectedAvailable:sellable?current+fresh.length:0,
      };
    });
    return {groups,fingerprint,view,issues,canUpload:!issues.length&&groups.some(g=>g.fresh.length>0)};
  }

  async preview(content:string) {
    const parsed=parseManufacturerStockCsv(content);
    return this.stock.atomic(async tx=>{
      const r=await this.review(tx,content,parsed);
      return {groups:r.view,fingerprint:r.fingerprint,issues:r.issues.slice(0,200),issueCount:r.issues.length,canUpload:r.canUpload};
    });
  }

  async commit(content:string, fingerprint:string, actorId:string) {
    const parsed=parseManufacturerStockCsv(content);
    return this.stock.atomic(async tx=>{
      const r=await this.review(tx,content,parsed);
      if(!r.canUpload||r.fingerprint!==fingerprint) {
        throw new ConflictException('This CSV can no longer be uploaded as reviewed. Run the preview again.');
      }
      const imported=new Map<string,string[]>();
      for(const {input,catalog,fresh} of r.groups){
        if(!fresh.length) continue;
        if(!catalog){
          try {
            await tx.execute(`insert into system_device_models (id,manufacturer,model,protocol_type,default_port,supported_features,status,
              configuration_instructions,created_by_user_id) values(?,?,?,?,?,?::jsonb,?,?,?)`,
            [randomUUID(),input.manufacturer,input.model,input.protocolType,input.defaultPort,JSON.stringify(input.supportedFeatures),input.status,input.configurationInstructions,actorId]);
          } catch (error) {
            if (error instanceof UniqueConstraintViolationException) {
              throw new ConflictException('A matching catalog model was just created. Run the preview again to import as a restock.');
            }
            throw error;
          }
        }
        const ids:string[]=[];
        for(const batch of chunks(fresh,1000)){
          const units=batch.map(imei=>({id:randomUUID(),imei}));
          const inserted=await tx.execute<{id:string}[]>(`insert into fleet_devices (id,imei,manufacturer,model,firmware_version,tenant_id,status,lifecycle_status)
            select v.id,v.imei,?,?,'1.0.0',?,'active','assignable' from jsonb_to_recordset(?::jsonb) v(id text,imei text)
            on conflict do nothing returning id`,[catalog?.manufacturer??input.manufacturer,catalog?.model??input.model,SYSTEM_TENANT_ID,JSON.stringify(units)]);
          if(inserted.length!==batch.length) throw new ConflictException('Device registrations changed. Run the preview again.');
          ids.push(...inserted.map(u=>u.id));
        }
        imported.set(input.key,ids);
      }
      // Give existing waitlist requests priority before reporting what's free. Email is still dispatched by the existing worker.
      await this.stock.allocate(tx);
      const counts=await this.stockCounts(tx,r.groups);
      const held=new Set((await tx.execute<{id:string}[]>(`select id from fleet_devices where hold_cause='stock_offer'
        and id in (select jsonb_array_elements_text(?::jsonb))`,[JSON.stringify([...imported.values()].flat())])).map(d=>d.id));
      return r.view.map((view,i)=>{
        const {input,catalog}=r.groups[i];
        const importedIds=imported.get(input.key)??[];
        return {manufacturer:view.manufacturer,model:view.model,mode:view.mode,added:importedIds.length,skipped:view.skipped,
          held:importedIds.filter(id=>held.has(id)).length,
          available:(catalog?.status??input.status)==='supported'?(counts.get(input.key)??0):0};
      });
    });
  }
}
