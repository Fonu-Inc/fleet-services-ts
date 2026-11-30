import { describe, expect, it } from 'vitest';
import { parseManufacturerStockCsv } from '@auth/device-stock/application/support/manufacturer-stock-csv';

const header = 'manufacturer,model,protocol_type,default_port,supports_obd,supports_fuel,supports_sos,status,config_instructions,initial_stock_quantity,imei';
const row=(imei:string, options:{maker?:string;model?:string;quantity?:number;port?:string;config?:string}={})=>
  `${options.maker??'TrackerKing'},${options.model??'EC33B'},tcp,${options.port??5001},true,false,true,supported,${options.config??''},${options.quantity??1},${imei}`;
const csv=(...rows:string[])=>[header,...rows].join('\n');

describe('manufacturer stock CSV',()=>{
  it('preserves leading zeros and supports quoted configuration and line breaks',()=>{
    const result=parseManufacturerStockCsv('\uFEFF'+csv(row('001234567890123',{config:'"AT, ""on""\r\nline2"'})));
    expect(result.issues).toEqual([]);
    expect(result.groups[0]).toMatchObject({defaultPort:5001,protocolType:'TCP',supportedFeatures:['obd2','sos'],
      configurationInstructions:'AT, "on"\nline2',units:[{line:2,imei:'001234567890123'}]});
  });
  it('groups case-insensitively, requires matching settings, and rejects duplicate IMEIs across models',()=>{
    const res=parseManufacturerStockCsv(csv(row('000000000000001',{quantity:2}),
      row('000000000000002',{maker:' trackerking ',model:'ec33b',quantity:2,port:'5002'}),
      row('000000000000001',{model:'Another'})));
    expect(res.groups).toHaveLength(1);
    expect(res.issues.map(e=>[e.line,e.reason])).toEqual([[3,expect.stringMatching(/same settings/)],[4,expect.stringMatching(/more than once/)]]);
  });
  it('rejects mismatched quantity, invalid identifiers, and broken CSV quoting',()=>{
    expect(parseManufacturerStockCsv(csv(row('123456789012345',{quantity:2}))).issues[0].reason).toMatch(/equal the number/);
    expect(parseManufacturerStockCsv(csv(row('123'))).issues[0].reason).toMatch(/15 digits/);
    expect(()=>parseManufacturerStockCsv(csv(row('123456789012345',{config:'"never closed'})))).toThrow(/Unclosed/);
    expect(()=>parseManufacturerStockCsv('imei,model\n123,EC33B')).toThrow(/Missing CSV columns/);
  });
});
