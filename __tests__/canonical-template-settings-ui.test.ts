import {expect,it} from "vitest";
import {canonicalTemplateSettingsAccess, canonicalServiceMaterialViewAccess, projectCanonicalTemplateEditor, decodeCanonicalServiceMaterialMappings,TEMPLATE_SETTING_KEY} from "../lib/canonical-template-settings-ui";
import {SYNTHETIC_PLAN_TEMPLATES} from "./fixtures/canonical-plan-template-catalog";
const catalog={projection:"plan-template-catalog",source:"saved",pricesVisible:false,templates:SYNTHETIC_PLAN_TEMPLATES,services:[]};
const edited=structuredClone(SYNTHETIC_PLAN_TEMPLATES);edited[0].name="قالب بعد تعديل متزامن";
const snapshot={ [TEMPLATE_SETTING_KEY]:JSON.stringify(edited),__versions:{[TEMPLATE_SETTING_KEY]:"test-exact-version"},__canWrite:[TEMPLATE_SETTING_KEY]};
it("clinical-only reads, settings operational authority is independent, cost-only can read material mapping",()=>{
 expect(canonicalTemplateSettingsAccess(["clinical.plans.view"],false)).toEqual({canRead:true,canRequestSettingsEdit:false});
 expect(canonicalTemplateSettingsAccess(["settings.view","settings.operational.edit"],false)).toEqual({canRead:false,canRequestSettingsEdit:false});
 expect(canonicalTemplateSettingsAccess(["clinical.plans.view","settings.view","settings.operational.edit"],false)).toMatchObject({canRequestSettingsEdit:true});
 expect(canonicalServiceMaterialViewAccess(["finance.cost-prices.view"],false)).toBe(true);
 expect(canonicalServiceMaterialViewAccess(["settings.operational.edit"],false)).toBe(false);
});
it("does not pair old catalogue with a newer stamp; only actual writer settings value is editable",()=>{
 expect(projectCanonicalTemplateEditor(catalog,snapshot,false)).toMatchObject({templates:SYNTHETIC_PLAN_TEMPLATES,canEdit:false,version:null});
 expect(projectCanonicalTemplateEditor(catalog,snapshot,true)).toMatchObject({templates:edited,canEdit:true,version:"test-exact-version"});
 expect(projectCanonicalTemplateEditor(catalog,{...snapshot,__canWrite:[]},true)).toMatchObject({canEdit:false,version:null});
 expect(projectCanonicalTemplateEditor(catalog,{...snapshot,__versions:{}},true)).toMatchObject({canEdit:false,version:null});
});
it("explicit fallback for an invalid saved setting cannot be silently overwritten",()=>{
 expect(projectCanonicalTemplateEditor({...catalog,source:"default-invalid-setting"},{...snapshot,[TEMPLATE_SETTING_KEY]:"{"},true)).toMatchObject({canEdit:false,invalidSetting:true,version:null});
 expect(projectCanonicalTemplateEditor({projection:"unknown"},snapshot,true)).toBeNull();
});
it("read-only service-material decoder rejects wider or malformed payloads",()=>{
 const row={id:1,serviceId:2,serviceName:"syn",itemId:3,itemName:"gloves",unit:"box",qtyPerUnit:0.25,note:null,createdBy:"syn"};
 expect(decodeCanonicalServiceMaterialMappings([row])).toEqual([row]);
 expect(decodeCanonicalServiceMaterialMappings([{...row,priceMinor:9999}])).toBeNull();
 expect(decodeCanonicalServiceMaterialMappings([{...row,qtyPerUnit:-1}])).toBeNull();
 expect(decodeCanonicalServiceMaterialMappings([row,row])).toBeNull();
});
