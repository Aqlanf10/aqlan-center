/** Real isolated PG18 evidence for canonical suspension authority and revocation. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl } from "./_setup";
import { readVerifiedDurableSession, type VerifiedDurableSession } from "../../lib/staff-durable-session";
import { issueDurableStaffSessionIn } from "../../lib/staff-durable-issuer";
import { admitCanonicalStaffSessionIn } from "../../lib/staff-session-admission";
import { updateStaffCapabilitiesIn } from "../../lib/staff-capability-editor";
import { changeCanonicalUserLoginSuspensionIn } from "../../lib/canonical-staff-suspension";
import { dropSyntheticSchema, installSyntheticCanonicalFixture, syntheticPool, syntheticSchemaName, waitForBlockedBy, type SyntheticAccount } from "./_canonical-ready-fixture";

assertRealPostgresUrl();
vi.stubEnv("SESSION_SECRET", "synthetic-canonical-staff-suspension-secret");
const schema = syntheticSchemaName();
const pool = syntheticPool(schema, 12);
const grants = { "staff.view": true, "staff.permissions.edit": true, "staff.accounts.disable": true };
const accounts: SyntheticAccount[] = [
  { id: 1, username: "susp-owner", role: "admin", password: "owner-pass" },
  { id: 2, username: "susp-manager-a", role: "reception", password: "manager-a-pass", grants },
  { id: 3, username: "susp-manager-b", role: "reception", password: "manager-b-pass", grants },
  { id: 4, username: "susp-target-a", role: "reception", password: "target-a-pass" },
  { id: 5, username: "susp-target-b", role: "reception", password: "target-b-pass" },
  { id: 6, username: "susp-higher", role: "accountant", password: "higher-pass", grants: { "finance.invoices.view": true } },
  { id: 7, username: "susp-target-c", role: "assistant", password: "target-c-pass" },
  { id: 8, username: "susp-reader", role: "reception", password: "reader-pass", grants: { "staff.view": true } },
];

beforeAll(async () => {
  await installSyntheticCanonicalFixture(pool, schema, { ownerId: 1, accounts, extraSql: `
    CREATE TABLE user_access_suspensions (
      id BIGSERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
      suspended_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
      suspended_by TEXT NOT NULL CHECK (length(btrim(suspended_by)) BETWEEN 1 AND 120),
      suspended_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), lifted_at TIMESTAMPTZ,
      lifted_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT, lifted_by TEXT, lift_reason TEXT,
      CHECK ((lifted_at IS NULL AND lifted_by IS NULL AND lift_reason IS NULL)
         OR (lifted_at IS NOT NULL AND lifted_by IS NOT NULL AND length(btrim(lifted_by)) BETWEEN 1 AND 120
           AND lift_reason IS NOT NULL AND length(btrim(lift_reason)) BETWEEN 3 AND 500))
    );
    CREATE UNIQUE INDEX user_access_suspensions_open_user_idx ON user_access_suspensions(user_id) WHERE lifted_at IS NULL;
  ` });
});
afterAll(async () => { await dropSyntheticSchema(pool, schema); await pool.end(); });

async function login(id: number): Promise<VerifiedDurableSession> {
  const account = accounts.find(a => a.id === id)!;
  const attempt = await issueDurableStaffSessionIn(pool, schema, { username: account.username, password: account.password, headers: new Headers() });
  if (attempt.kind !== "issued") throw new Error(`synthetic login failed: ${attempt.kind}`);
  return readVerifiedDurableSession(attempt.token)!;
}
const admit = (handle: VerifiedDurableSession) => admitCanonicalStaffSessionIn(pool, schema, handle);
const change = (actor: VerifiedDurableSession, targetUserId: number, action: "suspend" | "unsuspend") =>
  changeCanonicalUserLoginSuspensionIn(pool, schema, actor, { targetUserId, action, reason: "synthetic lifecycle witness" });
async function target(id: number) {
  const r = (await pool.query(`SELECT permissions, authorization_epoch::text AS epoch FROM ${schema}.users WHERE id=$1`, [id])).rows[0];
  return { doc: JSON.parse(r.permissions), epoch: r.epoch };
}
async function openCount(id: number) {
  return Number((await pool.query(`SELECT count(*) AS n FROM ${schema}.user_access_suspensions WHERE user_id=$1 AND lifted_at IS NULL`, [id])).rows[0].n);
}
async function lifecycleCount(id: number) {
  return Number((await pool.query(`SELECT count(*) AS n FROM ${schema}.audit_log WHERE entity_id=$1 AND action IN ('user.access.suspend','user.access.unsuspend')`, [String(id)])).rows[0].n);
}

it("protected owner and stronger/own targets are not manageable by a delegated editor", async () => {
  const manager = await login(2);
  const reader = await login(8);
  await expect(change(manager, 1, "suspend")).rejects.toMatchObject({ code: "owner_account_protected", status: 403 });
  await expect(change(manager, 2, "suspend")).rejects.toMatchObject({ code: "self_suspension_forbidden", status: 409 });
  await expect(change(manager, 6, "suspend")).rejects.toMatchObject({ code: "forbidden", status: 403 });
  await expect(change(reader, 4, "suspend")).rejects.toThrow("CAPABILITY_DENIED");
  expect(await openCount(1)).toBe(0);
  expect(await lifecycleCount(4)).toBe(0);
});

it("owner suspension and lift rotate only target revision, preserve grants, and never revive the old session", async () => {
  const owner = await login(1);
  const oldToken = await login(7);
  const baseline = await target(7);
  await change(owner, 7, "suspend");
  const suspended = await target(7);
  expect(suspended.doc).toEqual({ ...baseline.doc, revision: baseline.doc.revision + 1 });
  expect(BigInt(suspended.epoch)).toBe(BigInt(baseline.epoch) + 1n);
  expect(await admit(oldToken)).toBeNull();
  expect(await openCount(7)).toBe(1);
  await change(owner, 7, "suspend");
  expect(await target(7)).toEqual(suspended);
  expect(await lifecycleCount(7)).toBe(1);
  await change(owner, 7, "unsuspend");
  expect((await target(7)).doc).toEqual({ ...baseline.doc, revision: baseline.doc.revision + 2 });
  expect(await openCount(7)).toBe(0);
  expect(await lifecycleCount(7)).toBe(2);
  expect(await admit(oldToken)).toBeNull();
  expect(await admit(await login(7))).not.toBeNull();
  expect(await admit(owner)).not.toBeNull();
});

it("a delegated manager can suspend and lift a lower-authority account without touching grants", async () => {
  const manager = await login(2);
  const old = await login(4);
  const before = await target(4);
  await change(manager, 4, "suspend");
  expect(await admit(old)).toBeNull();
  expect((await target(4)).doc).toEqual({ ...before.doc, revision: before.doc.revision + 1 });
  await change(manager, 4, "unsuspend");
  expect((await target(4)).doc).toEqual({ ...before.doc, revision: before.doc.revision + 2 });
  expect(await admit(old)).toBeNull();
  expect(await admit(await login(4))).not.toBeNull();
  expect(await admit(manager)).not.toBeNull();
});

async function revokeBeforeQueuedChange(managerId: number, targetId: number, action: "suspend" | "unsuspend") {
  const owner = await login(1);
  const stale = await login(managerId);
  const revision = (await target(managerId)).doc.revision;
  const prior = await target(targetId), priorOpen = await openCount(targetId), priorAudits = await lifecycleCount(targetId);
  const holder = await pool.connect();
  let revoke: Promise<unknown> | undefined;
  let queued: Promise<unknown> | undefined;
  try {
    await holder.query("BEGIN");
    const pid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`aqlan.canonical.identity.substrate.v1:${schema}`]);
    revoke = updateStaffCapabilitiesIn(pool, schema, owner, { targetUserId: managerId, expectedRevision: revision, patientScope: "none", appointmentScope: "none", grants: { "staff.view": true } });
    void revoke.catch(() => {});
    await waitForBlockedBy(pool, pid, 10_000);
    queued = change(stale, targetId, action);
    void queued.catch(() => {});
    const deadline = Date.now() + 10_000;
    while ((await waitForBlockedBy(pool, pid, 10_000)).length < 2) {
      if (Date.now() > deadline) throw new Error("queued suspension fence barrier missing");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await holder.query("COMMIT");
    await revoke;
    await expect(queued).rejects.toThrow(/^STAFF_OPERATION_/);
    expect(await target(targetId)).toEqual(prior);
    expect(await openCount(targetId)).toBe(priorOpen);
    expect(await lifecycleCount(targetId)).toBe(priorAudits);
    expect(await admit(stale)).toBeNull();
  } finally {
    await holder.query("ROLLBACK").catch(() => {});
    holder.release();
    await Promise.allSettled([revoke, queued].filter(Boolean));
  }
}

it("a queued suspension cannot execute after the owner's earlier revocation commits", async () => {
  await revokeBeforeQueuedChange(2, 4, "suspend");
});
it("a queued lift cannot restore access after the earlier revocation commits", async () => {
  await change(await login(1), 5, "suspend");
  await revokeBeforeQueuedChange(3, 5, "unsuspend");
});
it("a failed audit rolls back both suspension and document revision", async () => {
  const owner = await login(1);
  const before = await target(7);
  const priorAudits = await lifecycleCount(7);
  await pool.query(`ALTER TABLE ${schema}.audit_log ADD CONSTRAINT suspension_audit_refusal CHECK (action<>'user.access.suspend') NOT VALID`);
  try {
    await expect(change(owner, 7, "suspend")).rejects.toThrow();
    expect(await target(7)).toEqual(before);
    expect(await openCount(7)).toBe(0);
    expect(await lifecycleCount(7)).toBe(priorAudits);
  } finally {
    await pool.query(`ALTER TABLE ${schema}.audit_log DROP CONSTRAINT suspension_audit_refusal`);
  }
});
