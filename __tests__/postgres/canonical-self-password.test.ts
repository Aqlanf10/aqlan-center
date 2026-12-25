/** Synthetic, real-PG18 self-password authority and revocation witness. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl } from "./_setup";
import { installSyntheticCanonicalFixture, dropSyntheticSchema, syntheticPool, syntheticSchemaName, waitForBlockedBy, type SyntheticAccount } from "./_canonical-ready-fixture";
import { readVerifiedDurableSession, type VerifiedDurableSession } from "../../lib/staff-durable-session";
import { issueDurableStaffSessionIn } from "../../lib/staff-durable-issuer";
import { admitCanonicalStaffSessionIn } from "../../lib/staff-session-admission";
import { changeCanonicalSelfPasswordIn } from "../../lib/canonical-self-password";

assertRealPostgresUrl();
vi.stubEnv("SESSION_SECRET", "synthetic-canonical-self-password-test-secret");
const schema = syntheticSchemaName(), pool = syntheticPool(schema, 12);
const accounts: SyntheticAccount[] = [
 { id: 1, username: "pw-owner", role: "admin", password: "old-owner-password" },
 { id: 2, username: "pw-staff", role: "assistant", password: "old-staff-password" },
 { id: 3, username: "pw-reader", role: "reception", password: "old-reader-password", grants: { "staff.view": true } },
 { id: 4, username: "pw-rollback", role: "accountant", password: "old-rollback-password" },
];
beforeAll(async () => { await installSyntheticCanonicalFixture(pool, schema, { ownerId: 1, accounts }); });
afterAll(async () => { await dropSyntheticSchema(pool, schema); await pool.end(); });

const login = (id: number, password: string) => issueDurableStaffSessionIn(pool, schema,
 { username: accounts.find(a => a.id === id)!.username, password, headers: new Headers() });
async function handle(id: number, password: string): Promise<VerifiedDurableSession> {
 const outcome = await login(id, password);
 if (outcome.kind !== "issued") throw new Error(`login failed: ${outcome.kind}`);
 return readVerifiedDurableSession(outcome.token)!;
}
const admit = (session: VerifiedDurableSession) => admitCanonicalStaffSessionIn(pool, schema, session);
const change = (session: VerifiedDurableSession, currentPassword: string, newPassword: string) =>
 changeCanonicalSelfPasswordIn(pool, schema, session, { currentPassword, newPassword });
async function row(id: number) {
 return (await pool.query(`SELECT id,username,role,permissions,password_hash,authorization_epoch::text AS epoch FROM ${schema}.users WHERE id=$1`, [id])).rows[0];
}
const audits = async (id: number) => (await pool.query(`SELECT details FROM ${schema}.audit_log WHERE entity_id=$1 AND action='user.update' ORDER BY id`, [String(id)])).rows;

it.each([1,2])("self changes password for subject %i independently of staff capabilities; all old sessions invalidated", async id => {
 const old = accounts.find(a => a.id === id)!.password, next = `new-subject-password-${id}`;
 const a = await handle(id, old), b = await handle(id, old), before = await row(id);
 const unrelated = await row(id === 1 ? 2 : 1);
 const outcome = await change(a, old, next);
 expect(outcome).toEqual({ kind: "changed" });
 const after = await row(id);
 expect(after).toEqual({ ...before, password_hash: after.password_hash, epoch: String(BigInt(before.epoch) + 1n) });
 expect(after.password_hash).not.toBe(before.password_hash);
 expect(await row(id === 1 ? 2 : 1)).toEqual(unrelated);
 expect(await admit(a)).toBeNull();
 expect(await admit(b)).toBeNull();
 expect((await login(id, old)).kind).toBe("invalid_credentials");
 expect(await admit(await handle(id, next))).not.toBeNull();
 expect(await audits(id)).toHaveLength(1);
 expect(JSON.stringify(await audits(id))).not.toContain(before.password_hash);
 expect(JSON.stringify(await audits(id))).not.toContain(after.password_hash);
 expect(JSON.stringify(await audits(id))).not.toContain(next);
});
it("wrong-current attempts are independently limited, not a login denial and never mutate credentials", async () => {
 const a = await handle(3, accounts[2].password), before = await row(3);
 for (let n=0; n<5; n++) expect(await change(a, "incorrect-password", "new-reader-password")).toEqual({ kind: "invalid_current" });
 expect(await change(a, accounts[2].password, "new-reader-password")).toMatchObject({ kind: "rate_limited" });
 expect(await row(3)).toEqual(before);
 expect(await audits(3)).toEqual([]);
 expect(await admit(await handle(3, accounts[2].password))).not.toBeNull();
});
it("failed audit rolls back the complete password update and revision", async () => {
 const a = await handle(4, accounts[3].password), before = await row(4);
 await pool.query(`ALTER TABLE ${schema}.audit_log ADD CONSTRAINT pw_audit_refusal CHECK(action<>'user.update') NOT VALID`);
 try {
  await expect(change(a, accounts[3].password, "new-rollback-password")).rejects.toThrow();
  expect(await row(4)).toEqual(before);
  expect(await admit(a)).not.toBeNull();
  expect(await audits(4)).toEqual([]);
 } finally { await pool.query(`ALTER TABLE ${schema}.audit_log DROP CONSTRAINT pw_audit_refusal`); }
});
it("two concurrent changes from the same signed credential cannot both succeed", async () => {
 const a = await handle(4, accounts[3].password), before = await row(4);
 const blocker = await pool.connect();
 let first: Promise<unknown> | undefined, second: Promise<unknown> | undefined;
 try {
  await blocker.query("BEGIN");
  const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`aqlan.canonical.identity.substrate.v1:${schema}`]);
  first = change(a, accounts[3].password, "new-concurrent-password-one"); void first.catch(() => {});
  await waitForBlockedBy(pool, pid, 10_000);
  second = change(a, accounts[3].password, "new-concurrent-password-two"); void second.catch(() => {});
  const deadline = Date.now()+10_000;
  while ((await waitForBlockedBy(pool,pid,10_000)).length<2) {
   if (Date.now()>deadline) throw new Error("concurrent password queue missing");
   await new Promise(resolve=>setTimeout(resolve,25));
  }
  await blocker.query("COMMIT");
  await expect(first).resolves.toEqual({ kind: "changed" });
  await expect(second).rejects.toThrow(/^STAFF_OPERATION_/);
  const after = await row(4);
  expect(after.epoch).toBe(String(BigInt(before.epoch)+1n));
  expect(await audits(4)).toHaveLength(1);
  expect(await admit(a)).toBeNull();
  expect((await login(4, "new-concurrent-password-two")).kind).toBe("invalid_credentials");
  expect(await admit(await handle(4, "new-concurrent-password-one"))).not.toBeNull();
 } finally {
  await blocker.query("ROLLBACK").catch(()=>{});
  blocker.release();
  await Promise.allSettled([first, second].filter(Boolean));
 }
});
