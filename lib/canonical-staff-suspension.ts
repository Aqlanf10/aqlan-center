import "server-only";
import { getPool, usesSharedLocalDatabaseConnection, type DbClient, type DbPool } from "./db";
import { withIsolation } from "./transactions";
import { staffIdentitySchemaName } from "./staff-identity-substrate-schema.mjs";
import { staffLifecycleLockKey } from "./legacy-staff-schema.mjs";
import { loadAdministrativeTargetState, loadExclusiveWriterAuthority } from "./staff-authority-proof-internal";
import { validateStaffAccountChange } from "./staff-capabilities";
import { revalidateVerifiedDurableSession, type VerifiedDurableSession } from "./staff-durable-session";
import { liftUserLoginSuspensionOn, StaffLifecycleError, suspendUserLoginAccessOn } from "./staff-lifecycle";

async function transactionId(client: DbClient): Promise<string> {
  await client.query("SAVEPOINT staff_suspension_transaction_check");
  await client.query("RELEASE SAVEPOINT staff_suspension_transaction_check");
  const { rows } = await client.query<{ xid: string; isolation: string }>("SELECT pg_current_xact_id()::text AS xid,current_setting('transaction_isolation') AS isolation");
  if (rows.length !== 1 || rows[0].isolation !== "read committed") throw new Error("STAFF_OPERATION_TRANSACTION_REQUIRED");
  return rows[0].xid;
}

interface ChangeInput {
  readonly targetUserId: number;
  readonly action: "suspend" | "unsuspend";
  readonly reason: unknown;
}

/** Suspension is an authority writer: take the exclusive lifecycle fence first
 * and prove the actor and target only after acquiring it. Grants, the write and
 * the audit evidence are in the same transaction. No legacy role fallback. */
export async function changeCanonicalUserLoginSuspensionIn(
  pool: DbPool, schema: string, session: VerifiedDurableSession, input: ChangeInput,
) {
  const s = staffIdentitySchemaName(schema);
  if (!Number.isSafeInteger(input.targetUserId) || input.targetUserId <= 0) {
    throw new StaffLifecycleError("invalid_user_id", 400, "معرّف الحساب غير صالح.");
  }
  if (input.action !== "suspend" && input.action !== "unsuspend") {
    throw new StaffLifecycleError("invalid_action", 400, "الإجراء غير مدعوم.");
  }
  return withIsolation(pool, "READ COMMITTED", async client => {
    const xid = await transactionId(client);
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [staffLifecycleLockKey(s)]);
    const actor = await loadExclusiveWriterAuthority(client, session, "staff.permissions.edit", s);
    const target = await loadAdministrativeTargetState(client, input.targetUserId, s, "update");
    const targetPolicy = validateStaffAccountChange(actor.access, {
      userId: target.user.id, ownerUserId: target.ownerUserId, isOwner: target.isOwner, document: target.document,
    }, ["accounts.disable"]);
    if (!targetPolicy.ok) {
      const code = target.isOwner ? "owner_account_protected"
        : target.user.id === actor.user.id ? "self_suspension_forbidden" : "forbidden";
      throw new StaffLifecycleError(code, target.user.id === actor.user.id ? 409 : 403,
        "لا تملك صلاحية تعليق أو رفع تعليق هذا الحساب وفق نطاق تفويضك.");
    }
    // Preserve idempotent repeat-suspend semantics; never rotate on a no-op.
    const { rows: open } = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM ${s}.user_access_suspensions WHERE user_id=$1 AND lifted_at IS NULL FOR UPDATE`,
      [target.user.id],
    );
    const needsRevision = input.action === "unsuspend" || open.length === 0;
    const previous = target.document.revision;
    const next = previous + 1;
    if (needsRevision && (!Number.isSafeInteger(next) || next > 2147483647)) {
      throw new StaffLifecycleError("permission_revision_exhausted", 409, "تعذّر تحديث مراجعة الحساب بأمان.");
    }
    const common = {
      targetUserId: target.user.id,
      reason: input.reason,
      actor: { userId: actor.user.id, username: actor.user.username, role: actor.user.role },
      ...(needsRevision ? { sessionRevision: { previous, next } } : {}),
    };
    const outcome = input.action === "unsuspend"
      ? { ok: true as const, ...(await liftUserLoginSuspensionOn(client, common, s)) }
      : { ok: true as const, suspension: await suspendUserLoginAccessOn(client, common, s) };
    if (needsRevision) {
      // Rotate only the monotonic document revision, never grant values/scopes or
      // confirmation. The existing frozen trigger advances the account epoch.
      // A pre-suspension session stays invalid after lift, including legacy
      // historical suspensions whose revision was not advanced at creation.
      const document = { ...target.document, revision: next };
      const { rows } = await client.query<{ authorization_epoch: string }>(
        `UPDATE ${s}.users SET permissions=$2
           WHERE id=$1 AND authorization_mode='canonical' AND authorization_epoch=$3
             AND (permissions::jsonb->>'revision')::bigint=$4
         RETURNING authorization_epoch::text`,
        [target.user.id, JSON.stringify(document), target.user.authorizationEpoch, previous],
      );
      if (rows.length !== 1 || BigInt(rows[0].authorization_epoch) !== BigInt(target.user.authorizationEpoch) + 1n) {
        throw new StaffLifecycleError("stale_account_revision", 409, "تغيّر الحساب؛ أعد تحميل بياناته.");
      }
      const confirmed = await loadAdministrativeTargetState(client, target.user.id, s, "update");
      if (confirmed.document.revision !== next) throw new StaffLifecycleError("stale_account_revision", 409, "تعذّر إثبات تحديث مراجعة الحساب.");
    }
    await loadExclusiveWriterAuthority(client, session, "staff.permissions.edit", s);
    if (await transactionId(client) !== xid || !revalidateVerifiedDurableSession(session)) throw new Error("STAFF_OPERATION_SESSION_EXPIRED");
    return outcome;
  });
}

export async function changeCanonicalUserLoginSuspension(session: VerifiedDurableSession, input: ChangeInput) {
  if (process.env.USE_LOCAL_DB === "true" || usesSharedLocalDatabaseConnection()) {
    throw new Error("STAFF_OPERATION_EXCLUSIVE_CONNECTION_REQUIRED");
  }
  return changeCanonicalUserLoginSuspensionIn(getPool(), "public", session, input);
}
