import "server-only";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { hashPassword, verifyPassword } from "./auth";
import { getPool, insertAuditRow, usesSharedLocalDatabaseConnection, type DbClient, type DbPool } from "./db";
import { withIsolation } from "./transactions";
import { staffIdentitySchemaName } from "./staff-identity-substrate-schema.mjs";
import { staffLifecycleLockKey } from "./legacy-staff-schema.mjs";
import { loadExclusiveSelfPasswordAuthority, loadLockedIssuanceAuthority } from "./staff-authority-proof-internal";
import { revalidateVerifiedDurableSession, type VerifiedDurableSession } from "./staff-durable-session";
import { consumeStaffAccountLimit } from "./login-limit-storage";

export type CanonicalSelfPasswordOutcome =
 | { readonly kind: "changed" }
 | { readonly kind: "invalid_current" }
 | { readonly kind: "rate_limited"; readonly retryAfterSeconds: number };

export class CanonicalSelfPasswordInputError extends Error {}

async function transactionId(client: DbClient) {
 await client.query("SAVEPOINT staff_self_password_transaction_check");
 await client.query("RELEASE SAVEPOINT staff_self_password_transaction_check");
 const { rows } = await client.query<{ xid: string; isolation: string }>("SELECT pg_current_xact_id()::text AS xid,current_setting('transaction_isolation') AS isolation");
 if (rows.length !== 1 || rows[0].isolation !== "read committed") throw new Error("STAFF_OPERATION_TRANSACTION_REQUIRED");
 return rows[0].xid;
}

/** Authority writer, never an account reset API or a token issuer. Subject is
 * exclusively the currently admitted session. Wrong passwords commit only the
 * independent attempt counter; successful changes atomically revoke all old
 * sessions, preserve grants and append audit evidence. A fresh login is required. */
export async function changeCanonicalSelfPasswordIn(
 pool: DbPool, schema: string, session: VerifiedDurableSession,
 input: { readonly currentPassword: string; readonly newPassword: string },
): Promise<CanonicalSelfPasswordOutcome> {
 const s = staffIdentitySchemaName(schema);
 const { currentPassword, newPassword } = input;
 if (typeof currentPassword !== "string" || currentPassword.length < 1 || currentPassword.length > 1024
     || typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 200 || currentPassword === newPassword) {
   throw new CanonicalSelfPasswordInputError("كلمة المرور الجديدة أو الحالية غير صالحة.");
 }
 return withIsolation<CanonicalSelfPasswordOutcome>(pool, "READ COMMITTED", async client => {
  const xid = await transactionId(client);
  await client.query("SET LOCAL lock_timeout = '5s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [staffLifecycleLockKey(s)]);
  const before = await loadExclusiveSelfPasswordAuthority(client, session, s);
  const limitKey = createHash("sha256").update(`password-change:${before.user.username.toLowerCase()}`).digest("hex");
  const limit = await consumeStaffAccountLimit(client, limitKey, s);
  if (!limit.allowed) return { kind: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds };
  if (!(await verifyPassword(currentPassword, before.user.passwordHash))) return { kind: "invalid_current" };
  const passwordHash = await hashPassword(newPassword);
  // The same actor and current credential must still be proved before writing.
  const live = await loadExclusiveSelfPasswordAuthority(client, session, s);
  if (!isDeepStrictEqual(live, before)) throw new Error("STAFF_OPERATION_CREDENTIAL_STALE");
  const { rows } = await client.query<{ epoch: string }>(
    `UPDATE ${s}.users SET password_hash=$2
       WHERE id=$1 AND authorization_mode='canonical' AND authorization_epoch::text=$3 AND password_hash=$4
     RETURNING authorization_epoch::text AS epoch`,
    [before.user.id, passwordHash, before.user.authorizationEpoch, before.user.passwordHash],
  );
  if (rows.length !== 1 || BigInt(rows[0].epoch) !== BigInt(before.user.authorizationEpoch) + 1n) {
    throw new Error("STAFF_OPERATION_CREDENTIAL_STALE");
  }
  await insertAuditRow(client, { action: "user.update", entity: "user", entityId: before.user.id,
    entityLabel: before.user.username, actor: before.user.username, actorRole: before.user.role,
    details: { selfCredentialChange: true, sessionsRevoked: true } }, s);
  const after = await loadLockedIssuanceAuthority(client, before.user.id, s);
  if (!isDeepStrictEqual(after, { ...before, user: { ...before.user, passwordHash, authorizationEpoch: rows[0].epoch } })) {
    throw new Error("STAFF_OPERATION_CREDENTIAL_STALE");
  }
  if (await transactionId(client) !== xid || !revalidateVerifiedDurableSession(session)) throw new Error("STAFF_OPERATION_SESSION_EXPIRED");
  return { kind: "changed" };
 });
}

export async function changeCanonicalSelfPassword(session: VerifiedDurableSession, input: { currentPassword: string; newPassword: string }) {
 if (process.env.USE_LOCAL_DB === "true" || usesSharedLocalDatabaseConnection()) {
  throw new Error("STAFF_OPERATION_EXCLUSIVE_CONNECTION_REQUIRED");
 }
 return changeCanonicalSelfPasswordIn(getPool(), "public", session, input);
}
