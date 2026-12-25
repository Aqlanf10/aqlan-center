import {describe,it,expect} from "vitest";
import {canonicalPageFor,canonicalPageAllowed,canonicalPagesFor} from "../lib/canonical-navigation";
describe("specialized settings exact canonical navigation",()=>{
 it("requires both read grants for material rates and independent settings read for appointment services",()=>{
  const a=canonicalPageFor("/settings/appointment-services")!,m=canonicalPageFor("/settings/material-rates")!;
  expect(a).not.toBeNull();expect(m).not.toBeNull();
  expect(canonicalPageFor("/settings/material-rates/extra")).toBeNull();
  expect(canonicalPageFor("/settings/appointment-services/extra")).toBeNull();
  for(const p of [a,m]){expect(canonicalPageAllowed(p,[],false,{role:"admin"})).toBe(false);expect(canonicalPageAllowed(p,["settings.operational.edit"],false)).toBe(false);expect(canonicalPageAllowed(p,[],true)).toBe(true);}
  expect(canonicalPageAllowed(a,["settings.view"],false)).toBe(true);
  expect(canonicalPageAllowed(m,["settings.view"],false)).toBe(false);
  expect(canonicalPageAllowed(m,["finance.cost-prices.view"],false)).toBe(false);
  expect(canonicalPageAllowed(m,["settings.view","finance.cost-prices.view"],false)).toBe(true);
  expect(canonicalPagesFor(["settings.view"],false).map(p=>p.href)).not.toContain("/settings/material-rates");
 });
 it("permits exact template and material-mapping screens only for their read grants",()=>{
  const t=canonicalPageFor("/settings/plan-templates")!,m=canonicalPageFor("/settings/service-materials")!;
  expect(t).not.toBeNull();expect(m).not.toBeNull();
  expect(canonicalPageFor("/settings/plan-templates/extra")).toBeNull();
  expect(canonicalPageFor("/settings/service-materials/extra")).toBeNull();
  for(const p of [t,m]){expect(canonicalPageAllowed(p,["settings.operational.edit"],false)).toBe(false);expect(canonicalPageAllowed(p,[],true)).toBe(true);}
  expect(canonicalPageAllowed(t,["clinical.plans.view"],false)).toBe(true);
  expect(canonicalPageAllowed(t,["finance.cost-prices.view"],false)).toBe(false);
  expect(canonicalPageAllowed(m,["finance.cost-prices.view"],false)).toBe(true);
  expect(canonicalPageAllowed(m,["clinical.plans.view"],false)).toBe(false);
 });
});
