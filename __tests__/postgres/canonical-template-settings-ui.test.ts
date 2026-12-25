import { randomBytes } from "node:crypto";
import {afterAll,beforeAll,expect,it,vi} from "vitest";
import {assertRealPostgresUrl,stubPostgresEnv} from "./_setup";
import {openCanonicalInventoryDatabase,type CanonicalInventoryDatabase} from "./_canonical-inventory-fixture";
import {seedCanonicalPlanTemplateCatalog,SYNTHETIC_PLAN_TEMPLATES} from "../fixtures/canonical-plan-template-catalog";
import {projectCanonicalTemplateEditor,decodeCanonicalServiceMaterialMappings,TEMPLATE_SETTING_KEY} from "../../lib/canonical-template-settings-ui";
vi.mock("server-only",()=>({}));
assertRealPostgresUrl();stubPostgresEnv();vi.stubEnv("SESSION_SECRET",randomBytes(32).toString("hex"));
const db=await import("../../lib/db");
const plan=await import("../../lib/canonical-plan-templates");
const settings=await import("../../lib/canonical-settings");
const materials=await import("../../lib/canonical-services");
const accounts={
 owner:{username:"syn-template-owner",role:"admin"},
 clinical:{username:"syn-template-clinical",role:"doctor",grants:{"clinical.plans.view":true}},
 editor:{username:"syn-template-editor",role:"reception",grants:{"clinical.plans.view":true,"settings.view":true,"settings.operational.edit":true}},
 cost:{username:"syn-template-cost",role:"accountant",grants:{"finance.cost-prices.view":true}},
 ops:{username:"syn-template-ops",role:"reception",grants:{"settings.view":true,"settings.operational.edit":true}},
 none:{username:"syn-template-none",role:"admin"},
} as const;
let fx:CanonicalInventoryDatabase<keyof typeof accounts>,serviceId:number,itemId:number;
beforeAll(async()=>{
 fx=await openCanonicalInventoryDatabase(db,accounts,"owner");
 serviceId=(await seedCanonicalPlanTemplateCatalog(fx.pool)).service;
 itemId=(await fx.pool.query("INSERT INTO inventory_items(name,unit,created_by) VALUES('SYN mapping witness','box','synthetic') RETURNING id")).rows[0].id;
},180000);
afterAll(async()=>{await fx?.close();});
const patch=(templates:unknown,version:string|null)=>settings.parseCanonicalSettingsUpdate({[TEMPLATE_SETTING_KEY]:JSON.stringify(templates),__versions:{[TEMPLATE_SETTING_KEY]:version},__reason:"Synthetic template settings"});
it("clinical-only catalog hides prices; exact template editor pairs version/value despite different snapshots; CAS refuses stale draft",async()=>{
 const clinical=await fx.session("clinical"),editor=await fx.session("editor");
 const old=await plan.readCanonicalPlanTemplates(clinical);
 expect(old.pricesVisible).toBe(false);
 expect(old.services.every(service=>!Object.hasOwn(service,"price"))).toBe(true);
 await expect(settings.readCanonicalSettings(clinical)).rejects.toThrow("CAPABILITY_DENIED");
 await expect(plan.readCanonicalPlanTemplates(await fx.session("none"))).rejects.toThrow("CAPABILITY_DENIED");
 const start=await settings.readCanonicalSettings(editor);
 const b=structuredClone(SYNTHETIC_PLAN_TEMPLATES);b[0].name="قالب ب متزامن";
 const written=await settings.commandCanonicalSettingsWrite(editor,patch(b,start.__versions[TEMPLATE_SETTING_KEY]));
 expect(written.__changed).toContain(TEMPLATE_SETTING_KEY);
 const newer=await settings.readCanonicalSettings(editor);
 const ui=projectCanonicalTemplateEditor(old,newer,true)!;
 expect(ui).toMatchObject({templates:b,canEdit:true,version:newer.__versions[TEMPLATE_SETTING_KEY]});
 const c=structuredClone(b);c[0].name="قالب ج متزامن";
 await settings.commandCanonicalSettingsWrite(editor,patch(c,ui.version));
 await expect(settings.commandCanonicalSettingsWrite(editor,patch(b,ui.version))).rejects.toMatchObject({status:409});
 expect((await plan.readCanonicalPlanTemplates(clinical)).templates).toEqual(c);
 await expect(settings.commandCanonicalSettingsWrite(clinical,patch(b,ui.version))).rejects.toThrow("CAPABILITY_DENIED");
});
it("malformed saved template discloses fallback without granting an editable value",async()=>{
 await fx.pool.query("UPDATE settings SET value='{' WHERE key=$1",[TEMPLATE_SETTING_KEY]);
 const editor=await fx.session("editor");
 const catalog=await plan.readCanonicalPlanTemplates(editor),snapshot=await settings.readCanonicalSettings(editor);
 expect(catalog.source).toBe("default-invalid-setting");
 expect(projectCanonicalTemplateEditor(catalog,snapshot,true)).toMatchObject({invalidSetting:true,canEdit:false,version:null});
});
it("actual mapping read is price-free with only cost grant; operational-only and unrelated roles cannot read",async()=>{
 const cost=await fx.session("cost"),ops=await fx.session("ops");
 await materials.commandCanonicalServiceMaterialSet(ops,{serviceId,itemId,qtyPerUnit:0.25});
 const rows=await materials.readCanonicalServiceMaterials(cost,new URLSearchParams());
 const decoded=decodeCanonicalServiceMaterialMappings(rows)!;
 expect(decoded).toEqual(expect.arrayContaining([expect.objectContaining({serviceId,itemId,qtyPerUnit:0.25,serviceName:"خدمة اصطناعية"})]));
 expect(JSON.stringify(decoded)).not.toMatch(/priceMinor|9900123|8800123|7700123/);
 await expect(materials.readCanonicalServiceMaterials(ops,new URLSearchParams())).rejects.toThrow("CAPABILITY_DENIED");
 await expect(materials.readCanonicalServices(cost,new URLSearchParams())).rejects.toThrow("CAPABILITY_DENIED");
 await expect(materials.commandCanonicalServiceMaterialRemove(cost,String(decoded.find(r=>r.serviceId===serviceId)!.id))).rejects.toThrow("CAPABILITY_DENIED");
});
