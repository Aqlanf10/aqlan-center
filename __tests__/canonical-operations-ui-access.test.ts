import { describe,it,expect } from "vitest";
import { canonicalInventoryDestinations } from "../lib/canonical-inventory-ui";
import { canonicalLeadershipAccess } from "../lib/canonical-leadership-ui";
describe("canonical operational links respect exact grants",()=>{
  it("hides procurement and custody until schema rollout, even for owner",()=>{
    expect(canonicalInventoryDestinations([],true,false)).toEqual([]);
    expect(canonicalInventoryDestinations(["inventory.requests.view"],false,true).map(x=>x.href)).toEqual(["/inventory/procurement"]);
    expect(canonicalInventoryDestinations(["inventory.custody.view"],false,true).map(x=>x.href)).toEqual(["/inventory/custody"]);
  });
  it("does not open clinic wide tasks or referral reviews from an accountant title",()=>{
    const grants=["reports.financial.view","finance.profits.view"];
    const account=canonicalLeadershipAccess({role:"accountant",capabilities:grants,patientScope:"all",appointmentScope:"all"});
    expect(account).toMatchObject({finance:true,day:true,tasks:false,attendance:false,lab:false,lanes:["reception"]});
    expect(canonicalLeadershipAccess({role:"accountant",capabilities:grants,patientScope:"all",appointmentScope:"none"})).toMatchObject({finance:true,day:false,lanes:[]});
    expect(canonicalLeadershipAccess({role:"admin",capabilities:[],patientScope:"all",appointmentScope:"all"})).toMatchObject({finance:false,day:false,lanes:[]});
  });
});
