import { describe, expect, it } from "vitest";
import { governedHr } from "../lib/hr-navigation";
import { canonicalAnnouncementsAccess } from "../lib/canonical-announcements-access";
describe("independent canonical HR and announcement grants", () => {
 it("enables only attendance record, correction or directory read, not blind schedule manage",()=>{
  for (const cap of ["hr.attendance.record","hr.directory.view"]) {
   const hr=governedHr({canonical:true,capabilities:[cap]})!;
   expect(hr.allows("attendance")).toBe(true);
   expect(hr.allows("staff")).toBe(false);
   expect(hr.allows("payroll")).toBe(false);
   expect(hr.allows("tasks")).toBe(false);
  }
  expect(governedHr({canonical:true,capabilities:["hr.schedules.manage"]})!.allows("attendance")).toBe(false);
  expect(governedHr({canonical:true,capabilities:["hr.attendance.correct"]})!.allows("attendance")).toBe(false);
  expect(governedHr({canonical:true,capabilities:["hr.attendance.record","hr.attendance.correct"]})!.allows("attendance")).toBe(true);
 });
 it("separates announcement read from edit and blind write",()=>{
  expect(canonicalAnnouncementsAccess()).toEqual({read:false,write:false});
  expect(canonicalAnnouncementsAccess(["settings.view"])).toEqual({read:true,write:false});
  expect(canonicalAnnouncementsAccess(["settings.operational.edit"])).toEqual({read:false,write:false});
  expect(canonicalAnnouncementsAccess(["settings.view","settings.operational.edit"])).toEqual({read:true,write:true});
  expect(canonicalAnnouncementsAccess([],true)).toEqual({read:true,write:true});
 });
});
