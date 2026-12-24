import { describe, expect, it } from "vitest";
import { canonicalPatientGrant, canonicalPatientWorkspace, hasCanonicalPatientScope } from "../lib/canonical-patient-workspace";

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
  it("patient prescription read/write grant stays independent",()=>{
    expect(canonicalPatientWorkspace(authority("clinical.prescriptions.write"),{...view,care:false}).tabs).toEqual(["summary","prescriptions"]);
  });
});
