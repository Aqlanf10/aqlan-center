import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, stubPostgresEnv } from "./_setup";
import { openCanonicalInventoryDatabase, type CanonicalInventoryDatabase } from "./_canonical-inventory-fixture";
vi.mock("server-only", () => ({}));
assertRealPostgresUrl();
stubPostgresEnv();
vi.stubEnv("SESSION_SECRET", randomBytes(32).toString("hex"));
const db = await import("../../lib/db");
const { readCanonicalOwnerSetupStatus } = await import("../../lib/canonical-owner-setup-read");
const { readStaffCapabilityTarget, updateStaffCapabilities } = await import("../../lib/staff-capability-editor");
const accounts = {
  owner: {username:"SYN-SETUP-OWNER", role:"admin"},
  adminZero: {username:"SYN-SETUP-NONE", role:"admin"},
  adminSettings: {username:"SYN-SETUP-SETTINGS", role:"admin", grants:{"settings.view":true}},
  doctor: {username:"SYN-SETUP-DOCTOR", role:"doctor"},
} as const;
let fx: CanonicalInventoryDatabase<keyof typeof accounts>;
beforeAll(async()=>{fx=await openCanonicalInventoryDatabase(db, accounts, "owner");},180000);
afterAll(async()=>{await fx?.close();});
it("projects the protected owner from a single admitted RR snapshot and no environment identifiers",async()=>{
  const result=await readCanonicalOwnerSetupStatus(await fx.session("owner"));
  expect(result).toMatchObject({entryMode:"canonical",ownerBound:true,currentUserIsOwner:true,currentUserEligible:false,hasPendingChallengeForCurrentUser:false,pendingChallengeExpiresAt:null,ownerSummary:{username:accounts.owner.username}});
  expect(result.environmentLabel).not.toMatch(/db=|proj=|renv=/);
});
it.each(["adminZero","adminSettings","doctor"] as const)("denies unprotected canonical %s despite role/view",async key=>{
 await expect(readCanonicalOwnerSetupStatus(await fx.session(key))).rejects.toThrow("CAPABILITY_DENIED");
});
it("stale session denied before reading owner status",async()=>{
 const owner=await fx.session("owner"), stale=await fx.session("adminSettings");
 const target=await readStaffCapabilityTarget(owner,fx.ids.adminSettings);
 await updateStaffCapabilities(owner,{targetUserId:fx.ids.adminSettings,expectedRevision:target.revision,patientScope:"none",appointmentScope:"none",grants:{}});
 await expect(readCanonicalOwnerSetupStatus(stale)).rejects.toThrow(/STALE|PERMISSIONS|ACCOUNT|SESSION/);
});
