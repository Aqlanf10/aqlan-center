import { isCanonicalPlanTemplateCatalog } from "./canonical-plan-template-projection";
import { effectiveTemplates, parseSpecialtyTemplates, type SpecialtyTemplate } from "./specialty-templates";

export const TEMPLATE_SETTING_KEY = "plans.specialty_templates";
export function canonicalTemplateSettingsAccess(capabilities: readonly string[]|undefined, owner:boolean|undefined) {
  const has=(grant:string)=>owner===true||capabilities?.includes(grant)===true;
  const canRead=has("clinical.plans.view");
  return {canRead,canRequestSettingsEdit:canRead&&has("settings.view")&&has("settings.operational.edit")};
}
/** The service-material display is a governed read-only restoration, not admission
 * of the existing mutation contracts from this screen. */
export function canonicalServiceMaterialViewAccess(capabilities:readonly string[]|undefined,owner:boolean|undefined):boolean {
  return owner===true||capabilities?.includes("finance.cost-prices.view")===true;
}
export interface TemplateEditorProjection {
  readonly templates:SpecialtyTemplate[];
  readonly customized:boolean;
  readonly invalidSetting:boolean;
  readonly canEdit:boolean;
  readonly version:string|null;
}
/** Never mate an old clinical template response with a newer settings stamp.
 * Editors derive BOTH the editable value and its stamp from the same authorized
 * settings response. Clinical readers never receive or request the settings
 * payload (or write metadata). A malformed source is a disclosed fallback,
 * not an editable replacement to be silently saved. */
export function projectCanonicalTemplateEditor(catalog:unknown, settings:unknown, mayRequestEdit:boolean):TemplateEditorProjection|null {
  if(!isCanonicalPlanTemplateCatalog(catalog))return null;
  const readOnly:TemplateEditorProjection={templates:catalog.templates,customized:catalog.source==="saved",
    invalidSetting:catalog.source==="default-invalid-setting",canEdit:false,version:null};
  if(!mayRequestEdit||!settings||typeof settings!=="object"||Array.isArray(settings))return readOnly;
  const snapshot=settings as Record<string,unknown>;
  const versions=snapshot.__versions;
  if(!Array.isArray(snapshot.__canWrite)||!snapshot.__canWrite.includes(TEMPLATE_SETTING_KEY)
    ||!versions||typeof versions!=="object"||Array.isArray(versions)||!Object.hasOwn(versions,TEMPLATE_SETTING_KEY)
    ||typeof snapshot[TEMPLATE_SETTING_KEY]!=="string")return readOnly;
  const version=(versions as Record<string,unknown>)[TEMPLATE_SETTING_KEY];
  if(version!==null&&(typeof version!=="string"||!version))return readOnly;
  const raw=snapshot[TEMPLATE_SETTING_KEY] as string;
  const parsed=parseSpecialtyTemplates(raw);
  if(!parsed.ok)return {templates:effectiveTemplates(raw).templates,customized:false,invalidSetting:true,canEdit:false,version:null};
  return {templates:parsed.templates,customized:Boolean(raw.trim()),invalidSetting:false,canEdit:true,version};
}

export interface ServiceMaterialView {
  readonly id:number; readonly serviceId:number; readonly serviceName:string;
  readonly itemId:number; readonly itemName:string; readonly unit:string;
  readonly qtyPerUnit:number; readonly note:string|null; readonly createdBy:string;
}
/** Allowlisted projection for the read-only screen; reject rather than guess
 * malformed quantities, other payload shapes or unexpected wider fields. */
export function decodeCanonicalServiceMaterialMappings(value:unknown):ServiceMaterialView[]|null {
  if(!Array.isArray(value))return null;
  const fields=["id","serviceId","serviceName","itemId","itemName","unit","qtyPerUnit","note","createdBy"].sort();
  const ids=new Set<number>();
  const result:ServiceMaterialView[]=[];
  for(const row of value){
    if(!row||typeof row!=="object"||Array.isArray(row)||Object.keys(row).sort().join("\u0000")!==fields.join("\u0000")
      ||!Number.isSafeInteger(row.id)||row.id<1||ids.has(row.id)
      ||!Number.isSafeInteger(row.serviceId)||row.serviceId<1||!Number.isSafeInteger(row.itemId)||row.itemId<1
      ||typeof row.serviceName!=="string"||typeof row.itemName!=="string"||typeof row.unit!=="string"
      ||typeof row.qtyPerUnit!=="number"||!Number.isFinite(row.qtyPerUnit)||row.qtyPerUnit<=0
      ||(row.note!==null&&typeof row.note!=="string")||typeof row.createdBy!=="string")return null;
    ids.add(row.id);
    result.push({id:row.id,serviceId:row.serviceId,serviceName:row.serviceName,itemId:row.itemId,itemName:row.itemName,
      unit:row.unit,qtyPerUnit:row.qtyPerUnit,note:row.note,createdBy:row.createdBy});
  }
  return result;
}
