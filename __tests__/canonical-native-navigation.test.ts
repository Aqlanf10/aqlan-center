import { describe, expect, it } from "vitest";
import { canonicalDestinationAllowed, canonicalMyWorkAccess, canonicalPagesFor } from "@/lib/canonical-navigation";

describe("native chrome keeps canonical authority", () => {
  it("does not extend owner-only routes to a delegated editor", () => {
    expect(canonicalDestinationAllowed("/settings/owner-setup", ["staff.permissions.edit", "settings.view"], false)).toBe(false);
    expect(canonicalDestinationAllowed("/settings/owner-setup", [], true)).toBe(true);
    expect(canonicalDestinationAllowed("/settings/patient-numbering", ["patients.number.manage"], false)).toBe(false);
  });
  it("keeps patient and appointment scopes independent", () => {
    const granted = ["appointments.create"] as const;
    const patientOnly = { patientScope: "all", appointmentScope: "none" } as const;
    expect(canonicalDestinationAllowed("/patients", granted, false, patientOnly)).toBe(true);
    expect(canonicalDestinationAllowed("/appointments", granted, false, patientOnly)).toBe(false);
    expect(canonicalDestinationAllowed("/requests", granted, false, { patientScope: "all", appointmentScope: "own" })).toBe(false);
    expect(canonicalDestinationAllowed("/requests", granted, false, { patientScope: "none", appointmentScope: "all" })).toBe(true);
  });
  it("admits audited settings views only via audit.view", () => {
    expect(canonicalDestinationAllowed("/settings/history", ["settings.view"], false)).toBe(false);
    expect(canonicalDestinationAllowed("/settings/audit", ["settings.view"], false)).toBe(false);
    expect(canonicalDestinationAllowed("/settings/history", ["audit.view"], false)).toBe(true);
    expect(canonicalDestinationAllowed("/settings/audit", ["audit.view"], false)).toBe(true);
    expect(canonicalDestinationAllowed("/settings/readiness", ["audit.view"], false)).toBe(true);
    expect(canonicalDestinationAllowed("/settings/readiness", ["settings.view"], false)).toBe(false);
    expect(canonicalDestinationAllowed("/settings/backup", ["settings.view", "staff.permissions.edit"], false)).toBe(false);
    expect(canonicalDestinationAllowed("/settings/backup", [], true)).toBe(true);
    expect(canonicalDestinationAllowed("/settings/backup/restore", [], true)).toBe(false);
    for (const held of ["/settings/export", "/settings/reset", "/settings/import"]) {
      expect(canonicalDestinationAllowed(held, [], true)).toBe(false);
    }
  });
  it("never widens a destination to unknown descendant routes", () => {
    for (const path of ["/inventory/procurement/unknown", "/staff-access/x", "/account/unknown", "/settings/owner-setup/unknown"]) {
      expect(canonicalDestinationAllowed(path, [], true)).toBe(false);
    }
    expect(canonicalDestinationAllowed("/inventory/procurement/review", ["inventory.requests.view"], false)).toBe(false);
    expect(canonicalDestinationAllowed("/inventory/procurement/review", ["inventory.requests.approve"], false)).toBe(true);
  });
  it("allows self-password only for the exact admitted-account destination, even with no grants", () => {
    expect(canonicalDestinationAllowed("/account", [], false)).toBe(true);
    expect(canonicalDestinationAllowed("/account/unknown", [], false)).toBe(false);
    expect(canonicalPagesFor([], false).map(page => page.href)).toEqual(["/account"]);
  });
  it("personal clinical feeds require real clinician linkage, and schedule/patient scopes are independent", () => {
    const grants=["clinical.referrals.manage"];
    expect(canonicalMyWorkAccess(grants,true,{linkedClinician:false})).toEqual({schedule:false,referrals:false,care:false});
    expect(canonicalDestinationAllowed("/my-work",grants,false,{patientScope:"all",appointmentScope:"all",linkedClinician:false})).toBe(false);
    expect(canonicalMyWorkAccess(grants,false,{patientScope:"none",appointmentScope:"own",linkedClinician:true})).toEqual({schedule:true,referrals:false,care:false});
    expect(canonicalDestinationAllowed("/my-work",[],false,{patientScope:"none",appointmentScope:"own",linkedClinician:true})).toBe(true);
    expect(canonicalDestinationAllowed("/my-work",[],false,{patientScope:"none",appointmentScope:"own",linkedClinician:false})).toBe(false);
    expect(canonicalDestinationAllowed("/my-work",grants,false,{patientScope:"own",appointmentScope:"none",linkedClinician:true})).toBe(true);
  });
  it("uses the exact same projection for menu and route access", () => {
    const pages = canonicalPagesFor(["staff.view"], false);
    expect(pages.map(page => page.href)).toContain("/settings/users");
    expect(pages.map(page => page.href)).not.toContain("/staff-access");
    expect(canonicalDestinationAllowed("/staff-access", ["staff.view"], false)).toBe(true);
    expect(canonicalDestinationAllowed("/staff-access", ["settings.view"], false)).toBe(false);
    expect(pages.every(page => canonicalDestinationAllowed(page.href, ["staff.view"], false))).toBe(true);
    expect(pages.map(page => page.href)).not.toContain("/settings/owner-setup");
  });
});
