import { expect, it } from "vitest";
import { governedHr } from "../lib/hr-navigation";
import { canonicalDestinationAllowed } from "../lib/canonical-navigation";

it("directory-only or admin label cannot enter the personnel or task screens", () => {
 const adminLabel = { canonical:true, isOwner:false, role:"admin", capabilities:["hr.directory.view"] };
 const view=governedHr(adminLabel)!;
 expect(view.allows("staff")).toBe(false);
 expect(view.allows("tasks")).toBe(false);
 expect(view.allows("attendance")).toBe(true);
 expect(view.has("hr.attendance.record")).toBe(false);
 expect(view.has("hr.attendance.correct")).toBe(false);
 expect(view.has("hr.schedules.manage")).toBe(false);
 expect(view.allows("payroll")).toBe(false);
 expect(canonicalDestinationAllowed("/hr",adminLabel.capabilities,false)).toBe(true);
});
it("self tasks and leave requests are independent from all other staff and payroll views", () => {
 const caps=["tasks.use","hr.leaves.request"];
 const view=governedHr({canonical:true,capabilities:caps})!;
 expect(view.allows("tasks")).toBe(true);
 expect(view.allows("leaves")).toBe(true);
 expect(view.allows("staff")).toBe(false);
 expect(view.allows("payroll")).toBe(false);
 expect(view.has("hr.directory.view")).toBe(false);
 expect(view.canExport).toBe(false);
 expect(canonicalDestinationAllowed("/hr",caps,false)).toBe(true);
 expect(canonicalDestinationAllowed("/hr/unknown",caps,false)).toBe(false);
});
it("staff management does not imply payroll or contract editing and schedule grants are independent", () => {
 const view=governedHr({canonical:true,capabilities:["hr.directory.view","hr.staff.manage","hr.schedules.manage"]})!;
 expect(view.allows("staff")).toBe(true);
 expect(view.allows("attendance")).toBe(true);
 expect(view.has("hr.attendance.record")).toBe(false);
 expect(view.canPay).toBe(false);
 expect(view.canEditContracts).toBe(false);
});
