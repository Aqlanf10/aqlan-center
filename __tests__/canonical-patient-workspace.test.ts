import { describe, expect, it } from "vitest";
import { canonicalPatientGrant, canonicalPatientWorkspace, hasCanonicalPatientScope, readCanonicalWorkspaceLocation } from "../lib/canonical-patient-workspace";

import { patientDestination, patientLocationHref } from "../lib/patient-navigation";
import { unifiedOrthoIntent } from "../lib/ortho-unit-preview";

const view = { care: true, balances: true, appointments: "all" as const };
const authority = (...capabilities: string[]) => ({ canonical:true, patientScope:"all" as const, appointmentScope:"none" as const, capabilities });
describe("canonical familiar patient workspace",()=>{
  it("preserves the six native tabs and eight treatment sections for the protected owner",()=>{
    const owner={canonical:true,isOwner:true};
    expect(canonicalPatientWorkspace(owner,view)).toEqual({
      tabs:["summary","treatment","today","account","prescriptions","files"],
      treatmentTabs:["chart","plans","cases","endo","ortho","lab","referrals","materials"],
    });
  });
  it("never treats a legacy session or a role label as authority",()=>{
    expect(hasCanonicalPatientScope({canonical:false,isOwner:true})).toBe(false);
    expect(canonicalPatientWorkspace(authority(),view)).toEqual({tabs:["summary"],treatmentTabs:[]});
  });
  it("denies every patient section without the record scope",()=>{
    expect(canonicalPatientWorkspace({...authority("finance.patient-ledger.view","clinical.ortho.view"),patientScope:"none"},view)).toEqual({tabs:[],treatmentTabs:[]});
  });
  it("independently proves finances and uses the accepted server's balance projection",()=>{
    expect(canonicalPatientWorkspace(authority("finance.patient-ledger.view"),view).tabs).toEqual(["summary","account"]);
    expect(canonicalPatientWorkspace(authority("finance.patient-ledger.view"),{...view,balances:false}).tabs).toEqual(["summary"]);
    expect(canonicalPatientWorkspace(authority(),view).tabs).not.toContain("account");
  });
  it("does not infer x-ray, laboratory, prescription or finance authority from clinical plans",()=>{
    expect(canonicalPatientWorkspace(authority("clinical.plans.view"),view)).toEqual({
      tabs:["summary","treatment","today"],treatmentTabs:["chart","plans","cases","endo","referrals","materials"],
    });
  });
  it("keeps independent orthopedic and lab grants separate from broad clinical projections",()=>{
    expect(canonicalPatientWorkspace(authority("clinical.ortho.view","clinical.lab.view"),{...view,care:false})).toEqual({tabs:["summary","treatment"],treatmentTabs:["ortho","lab"]});
  });
  it("files are visible only with an explicit x-ray grant, but upload does not imply a read grant",()=>{
    expect(canonicalPatientWorkspace(authority("clinical.xrays.upload"),{...view,care:false}).tabs).toEqual(["summary","files"]);
    expect(canonicalPatientGrant(authority("clinical.xrays.upload"),"clinical.xrays.view")).toBe(false);
  });
  it("adds only the signed checkout tab for a separately admitted checkout account; never creates clinical or finance scope",()=>{
    expect(canonicalPatientWorkspace(authority(),{...view,care:false,balances:false},true)).toEqual({tabs:["summary","today"],treatmentTabs:[]});
    expect(canonicalPatientWorkspace({...authority(),patientScope:"none"},{...view,care:false,balances:false},true)).toEqual({tabs:[],treatmentTabs:[]});
  });
  it("admits the invoice/lab viewer without giving ledger access or payment authority",()=>{
    const grants=authority("finance.invoices.view","clinical.lab.view");
    expect(canonicalPatientWorkspace(grants,{...view,balances:false}).tabs).toEqual(["summary","treatment","account"]);
    expect(canonicalPatientGrant(grants,"finance.patient-ledger.view")).toBe(false);
    expect(canonicalPatientGrant(grants,"finance.payments.collect")).toBe(false);
  });
  it("patient prescription read/write grant stays independent",()=>{
    expect(canonicalPatientWorkspace(authority("clinical.prescriptions.write"),{...view,care:false}).tabs).toEqual(["summary","prescriptions"]);
  });
});


describe("accepted canonical patient deep links", () => {
  it("retains the diagnostics pillar and case when temporarily visiting another patient tab", () => {
    const initial = readCanonicalWorkspaceLocation("?orthoPreview=1&tab=ceph&orthoCaseId=11",5);
    expect(initial).toMatchObject({tab:"treatment",sub:"ortho",context:{orthoCaseId:11,pillar:"diagnostics"}});
    const account = patientDestination("account",initial);
    const href = patientLocationHref("/patients/5?orthoPreview=1",patientDestination("ortho",account));
    const intent = unifiedOrthoIntent(new URL(href,"https://clinic.invalid").search,5);
    expect(intent).toMatchObject({open:true,invalid:false,context:{patientId:5,orthoCaseId:11,pillar:"diagnostics"}});
  });
  it("does not rewrite invalid or foreign references into a default clinical case", () => {
    for (const search of ["?tab=ceph&orthoCaseId=no", "?tab=ceph&patientId=8", "?tab=ceph&orthoCaseId=1&orthoCaseId=2"]) {
      const location = readCanonicalWorkspaceLocation(search,5);
      expect(location.context?.pillar).toBeUndefined();
      const href = patientLocationHref("/patients/5",location);
      expect(unifiedOrthoIntent(new URL(href,"https://clinic.invalid").search,5)).toEqual({open:true,invalid:true});
    }
  });
});
