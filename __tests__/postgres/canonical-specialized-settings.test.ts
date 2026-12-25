import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { afterAll,beforeAll,expect,it,vi } from "vitest";
import { assertRealPostgresUrl,stubPostgresEnv } from "./_setup";
import { openCanonicalInventoryDatabase,type CanonicalInventoryDatabase } from "./_canonical-inventory-fixture";
import {waitForBlockedBy} from "./_canonical-ready-fixture";
vi.mock("server-only",()=>({}));
assertRealPostgresUrl();stubPostgresEnv();vi.stubEnv("SESSION_SECRET",randomBytes(32).toString("hex"));
const db=await import("../../lib/db");
const users=await import("../../lib/canonical-settings-users");
const settings=await import("../../lib/canonical-settings");
const accounts={
 owner:{username:"syn-cfg-owner",role:"admin"},
 ops:{username:"syn-cfg-ops",role:"reception",grants:{"settings.view":true,"settings.operational.edit":true}},
 viewer:{username:"syn-cfg-viewer",role:"accountant",grants:{"settings.view":true,"finance.cost-prices.view":true}},
 finance:{username:"syn-cfg-finance",role:"accountant",grants:{"settings.view":true,"finance.cost-prices.view":true,"settings.finance.edit":true}},
 none:{username:"syn-cfg-none",role:"admin"},
} as const;
let fx:CanonicalInventoryDatabase<keyof typeof accounts>;
beforeAll(async()=>{fx=await openCanonicalInventoryDatabase(db,accounts,"owner");},180000);
afterAll(async()=>{await fx?.close();});
const request=(path:string,method:string,body?:unknown)=>new Request("http://127.0.0.1"+path,{method,headers:{"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
const ap="/api/settings/appointment-services", mr="/api/settings/material-rates";
it("appointment settings read and actual create/partial edit are independent grants; denied role cannot write",async()=>{
 const ops=await fx.session("ops"), viewer=await fx.session("viewer"), none=await fx.session("none");
 expect((await users.canonicalAppointmentServicesGet(request(ap+"?includeInactive=1","GET"),none)).status).toBe(403);
 expect((await users.canonicalAppointmentServicesGet(request(ap+"?includeInactive=1","GET"),viewer)).status).toBe(200);
 const body={code:"SYN_SETTINGS_LOCK",nameAr:"خدمة اختبار",specialty:"general",defaultDurationMinutes:20};
 expect((await users.canonicalAppointmentServicesPost(request(ap,"POST",body),viewer)).status).toBe(403);
 const created=await users.canonicalAppointmentServicesPost(request(ap,"POST",body),ops);
 expect(created.status).toBe(201);
 const row=await created.json();
 expect((await users.canonicalAppointmentServicesIdPatch(request(ap+"/"+row.id,"PATCH",{isActive:false}),String(row.id),viewer)).status).toBe(403);
 const blocker=await fx.pool.connect();
 const observer=new Pool({connectionString:fx.pool.options.connectionString,max:1,ssl:false});
 let update:Promise<Response>|undefined;
 try{
   await blocker.query("BEGIN");
   const {rows:[pid]}=await blocker.query<{pid:number}>("SELECT pg_backend_pid() AS pid");
   await blocker.query("UPDATE appointment_services SET default_duration_minutes=35 WHERE id=$1",[row.id]);
   update=users.canonicalAppointmentServicesIdPatch(request(ap+"/"+row.id,"PATCH",{isActive:false}),String(row.id),ops);
   expect((await waitForBlockedBy(observer,pid.pid,8000)).length).toBeGreaterThan(0);
   await blocker.query("COMMIT");
   const result=await update;
   expect(result.status).toBe(200);
   expect(await result.json()).toMatchObject({id:row.id,isActive:false,defaultDurationMinutes:35});
 }finally{await blocker.query("ROLLBACK").catch(()=>{});blocker.release();await update?.catch(()=>{});await observer.end();}
 expect((await fx.pool.query("SELECT default_duration_minutes,is_active FROM appointment_services WHERE id=$1",[row.id])).rows[0]).toEqual({default_duration_minutes:35,is_active:false});
});
it("material cost snapshot exposes category labels only and retains approved blind operational write",async()=>{
 const ops=await fx.session("ops"),viewer=await fx.session("viewer"), none=await fx.session("none");
 // Known synthetic category in the service catalogue; no price is admitted here.
 await fx.pool.query("INSERT INTO services(name,price_minor,is_active,price_configured,category) VALUES('SYN category witness',123456,TRUE,TRUE,'syn_material')");
 expect((await users.canonicalMaterialRatesGet(none)).status).toBe(403);
 expect((await users.canonicalMaterialRatesGet(ops)).status).toBe(403);
 const body={category:"syn_material",rate:7.5};
 expect((await users.canonicalMaterialRatesPost(request(mr,"POST",body),viewer)).status).toBe(403);
 expect((await users.canonicalMaterialRatesPost(request(mr,"POST",body),ops)).status).toBe(200);
 const read=await users.canonicalMaterialRatesGet(viewer);
 expect(read.status).toBe(200);
 const result=await read.json();
 expect(result.rates).toEqual(expect.arrayContaining([expect.objectContaining({category:"syn_material",rateBp:750})]));
 expect(result.categories.every((category:unknown)=>typeof category==="string")).toBe(true);
 expect(result.categories).toContain("syn_material");
 expect(JSON.stringify(result)).not.toContain("123456");
 expect(Object.keys(result).sort()).toEqual(["applied","categories","rates"]);
});
it("only independent settings.finance.edit enables material deduction policy, with reason and version",async()=>{
 const ops=await fx.session("ops"),viewer=await fx.session("viewer"), finance=await fx.session("finance");
 const key="finance.commission_material_rate";
 const p=await settings.readCanonicalSettings(finance);
 expect(p.__canWrite).toContain(key);
 expect((await settings.readCanonicalSettings(viewer)).__canWrite).not.toContain(key);
 const command=settings.parseCanonicalSettingsUpdate({[key]:"on",__versions:{[key]:p.__versions[key]},__reason:"اختبار سياسة الخصم المستقلة"});
 await expect(settings.commandCanonicalSettingsWrite(ops,command)).rejects.toMatchObject({status:403});
 await expect(settings.commandCanonicalSettingsWrite(viewer,command)).rejects.toMatchObject({status:403});
 await expect(settings.commandCanonicalSettingsWrite(finance,command)).resolves.toMatchObject({[key]:"on"});
 expect((await users.canonicalMaterialRatesPost(request(mr,"POST",{category:"syn_material",rate:9}),finance)).status).toBe(403);
});
