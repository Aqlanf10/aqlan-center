import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, stubPostgresEnv } from "./_setup";
import { openCanonicalInventoryDatabase, type CanonicalInventoryDatabase } from "./_canonical-inventory-fixture";
import { staffLifecycleLockKey } from "../../lib/legacy-staff-schema.mjs";
vi.mock("server-only",()=>({}));
assertRealPostgresUrl();stubPostgresEnv();vi.stubEnv("SESSION_SECRET",randomBytes(32).toString("hex"));
const db=await import("../../lib/db");
const {probeCanonicalStaffSession,admitCanonicalStaffSession}=await import("../../lib/staff-session-admission");
const {readStaffCapabilityTarget,updateStaffCapabilities}=await import("../../lib/staff-capability-editor");
const accounts={owner:{username:"syn-probe-owner",role:"admin"},staff:{username:"syn-probe-staff",role:"reception",grants:{"staff.view":true}}} as const;
let fx:CanonicalInventoryDatabase<keyof typeof accounts>;
beforeAll(async()=>{fx=await openCanonicalInventoryDatabase(db,accounts,"owner");},180000);
afterAll(async()=>{await fx?.close();});

it("one exact live scope, temporary fence contention is unavailable not invalid and the same credential resumes",async()=>{
  const handle=await fx.session("staff");
  expect(await probeCanonicalStaffSession(handle)).toMatchObject({kind:"current",view:{userId:fx.ids.staff,capabilities:["staff.view"],isOwner:false}});
  const blocker=await fx.pool.connect();
  try{
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[staffLifecycleLockKey("public")]);
    expect(await probeCanonicalStaffSession(handle)).toEqual({kind:"unavailable"});
    await blocker.query("ROLLBACK");
  }finally{await blocker.query("ROLLBACK").catch(()=>{});blocker.release();}
  expect(await probeCanonicalStaffSession(handle)).toMatchObject({kind:"current"});
});
it("revoking then restoring grants invalidates the old signed tuple forever; new credential sees exact current grant",async()=>{
  const owner=await fx.session("owner"),previous=await fx.session("staff");
  const before=await readStaffCapabilityTarget(owner,fx.ids.staff);
  await updateStaffCapabilities(owner,{targetUserId:fx.ids.staff,expectedRevision:before.revision,patientScope:"none",appointmentScope:"none",grants:{}});
  expect(await probeCanonicalStaffSession(previous)).toEqual({kind:"invalid"});
  expect(await admitCanonicalStaffSession(previous)).toBeNull();
  const current=await fx.session("staff");
  expect(await probeCanonicalStaffSession(current)).toMatchObject({kind:"current",view:{capabilities:[]}});
  const after=await readStaffCapabilityTarget(owner,fx.ids.staff);
  await updateStaffCapabilities(owner,{targetUserId:fx.ids.staff,expectedRevision:after.revision,patientScope:"none",appointmentScope:"none",grants:{"staff.view":true}});
  expect(await probeCanonicalStaffSession(previous)).toEqual({kind:"invalid"});
  expect(await probeCanonicalStaffSession(current)).toEqual({kind:"invalid"});
  expect(await probeCanonicalStaffSession(await fx.session("staff"))).toMatchObject({kind:"current",view:{capabilities:["staff.view"]}});
});
